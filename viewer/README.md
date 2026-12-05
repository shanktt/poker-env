# Poker Replay & Decision Inspector

Step-through viewer for `../runs/<run_id>/events.jsonl`.

```sh
npm install
npm run dev          # reads ../runs
npm run dev:sample   # reads ./fixtures (synthetic runs from scripts/make-sample.mjs)
npm run build        # typecheck + production build; `npm run preview` serves it with the same API
```

Set `POKER_RUNS_DIR=/some/dir` to point the API somewhere else. With no runs, drop an
`events.jsonl` onto the page or use **Open…**.

API (Vite dev/preview middleware, `server-plugin.ts`):
- `GET /api/runs` — run summaries, newest first
- `GET /api/runs/:runId/events` — parsed events array

Keys: `←/→` step · `Space` play/pause · `[ ]` prev/next hand · `Home/End` · `Esc` back to God view.
Click a seat to view from its POV (other hole cards and that seat's opponents' reasoning are hidden
until shown). The URL hash (`#run=…&hand=…&step=…`) is shareable.
