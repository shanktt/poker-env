# poker-env

A minimal, bitter-lesson LLM poker arena: No-Limit Hold'em run by [PokerKit](https://github.com/uoftcprg/pokerkit),
agents driven by the Vercel AI SDK v7 with a `bash` workspace and a `submit_action` tool. Agents get raw history
and tools; the harness doesn't build in any poker knowledge.

```
src/engine/    PokerEngine interface, PokerKit sidecar client, table manager, per-seat censored views
src/harness/   agent loop, token sliding-window context, tools, bash sandbox, providers, mock policies
src/           config (zod), runner, analytics, cli, events.jsonl schema
engine/        Python stdio JSON-lines sidecar wrapping pokerkit.NoLimitTexasHoldem
```

## Setup

```sh
npm install
(cd engine && uv sync)          # Python 3.13 + pokerkit in engine/.venv
```

## Run

```sh
npm run cli -- run configs/example_mock_6max.yaml        # $0: 5 mock policies, real harness path
npm run cli -- analyze runs/<run_id> [more dirs...] [--json]
npm run typecheck && npm test
```

For real models set `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `GOOGLE_GENERATIVE_AI_API_KEY`, `XAI_API_KEY` and start
from `configs/example_frontier_4max.yaml`. For OpenRouter seats (`provider: openrouter`) set `OPENROUTER_API_KEY`;
`configs/deepseek_v41_4max.yaml` shows upstream pinning via `openrouterProvider: { order, only, ignore, allowFallbacks }`
(sent as OpenRouter's `provider` routing object, with `reasoningEffort` sent as `reasoning.effort`). Mock seats use `provider: mock` with `model:` one of
`random | tight | aggressive | calling_station | bash_inspector`.

## How it works

- **Engine.** The sidecar holds one PokerKit hand at a time. Blinds, antes, bet collection, showdown and chip
  pushing are automated; cards are dealt from a deck the TS side shuffles from the run seed, so runs are
  reproducible and `rotateSeats: true` replays identical decks with every player in every seat. Illegal actions
  come back as structured errors. On an all-in before the river, the sidecar also computes equity-adjusted
  payoffs pot by pot (exact for <= 2 missing cards, seeded Monte Carlo otherwise).
- **Seats.** Each seat has `runs/<run_id>/seats/seat_<k>/` with `history.log` (PokerStars-style),
  `history.jsonl`, and `scratch/`. Both histories only contain what that seat legally saw: its own hole
  cards, public actions and board, and cards shown at showdown.
- **Turns.** Each user message is the delta since the seat's last turn plus a decision snapshot (position,
  cards, stacks, pot, exact legal actions). The model may call `bash` (cwd = its workspace, minimal env with
  no API keys, timeout, truncated output) and ends the turn with `submit_action`. Illegal submissions get the
  legal options back and can be retried `maxIllegalActionRetries` times; after that the table checks or folds.
  Every fallback is tagged `illegal_action`, `infra_error` or `max_steps`. Infra errors are retried with
  exponential backoff.
- **Context.** One conversation per seat, append-only so prompt caches stay warm. Active tokens = the final
  step's `inputTokens + outputTokens` from the last call, plus chars/4 for anything appended since. At
  `highWatermarkTokens` the oldest whole hands are dropped until the rest fits under `lowWatermarkTokens`. The
  kept messages go through `pruneMessages({ reasoning: 'all' })` and a trim notice is prepended. A
  context-length error from the provider triggers a forced trim, then a retry.
- **events.jsonl.** `run_start`, `hand_start`, `street_deal`, `decision` (prompt delta, every step's
  reasoning, tool calls and results, usage, timings), `action` (full public state after it), `hand_end`
  (ground truth, shown cards, payoffs, all-in EV, PHH), `run_end`. This is enough to replay a run without
  reconstructing anything (schema in `src/events.ts`).
- **Analytics.** Per player label across any number of runs: hands, net, bb/100, all-in EV bb/100, VPIP, PFR,
  AF, AFq, 3-bet, c-bet, WTSD, W$SD, a river/postflop bluff proxy (bets/raises where the hole cards don't
  improve on the board, using ground-truth cards), bash calls/hand, illegal actions, infra fallbacks,
  context trims, and tokens.

`LocalDirSandbox` only isolates at the process level (cwd and env). For untrusted models, implement the
`BashBackend` interface on a container such as Modal.
