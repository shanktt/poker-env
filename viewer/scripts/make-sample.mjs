// Generates a synthetic events.jsonl for exercising the viewer without the real
// engine. Betting is plausible, winners are random (no hand evaluation).
//   node scripts/make-sample.mjs [outDir] [hands] [seats]
import fs from "node:fs";
import path from "node:path";

const outDir = path.resolve(process.argv[2] ?? "fixtures/sample-run");
const HANDS = Number(process.argv[3] ?? 14);
const N = Number(process.argv[4] ?? 6);
const SB = 10, BB = 20, START = 2000;

let seed = 7;
const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
const pick = (a) => a[Math.floor(rnd() * a.length)];

const MODELS = [
  ["openai", "gpt-5", "GPT-5"],
  ["anthropic", "claude-opus-4-5", "Opus 4.5"],
  ["google", "gemini-3-pro", "Gemini 3 Pro"],
  ["xai", "grok-4", "Grok 4"],
  ["deepseek", "deepseek-v3.2", "DeepSeek V3.2"],
  ["openai", "o4-mini", "o4-mini"],
  ["anthropic", "claude-sonnet-4-5", "Sonnet 4.5"],
  ["google", "gemini-2.5-flash", "Gemini Flash"],
  ["mistral", "mistral-large", "Mistral Large"],
];

const events = [];
const emit = (e) => events.push(e);
const runId = `sample-${N}max`;
emit({
  type: "run_start",
  runId,
  startedAt: new Date(Date.now() - 3_600_000).toISOString(),
  config: { smallBlind: SB, bigBlind: BB, startingStack: START, hands: HANDS },
  seats: Array.from({ length: N }, (_, i) => ({
    seat: i,
    displayName: `Player ${i + 1}`,
    label: MODELS[i % MODELS.length][2],
    provider: MODELS[i % MODELS.length][0],
    model: MODELS[i % MODELS.length][1],
    reasoningEffort: pick(["low", "medium", "high"]),
    enableBash: i % 2 === 0,
    context: { highWatermarkTokens: 120000, lowWatermarkTokens: 60000 },
  })),
});

const RANKS = "23456789TJQKA";
const SUITS = "shdc";
const ctx = Array.from({ length: N }, () => 3000);
let stacks = Array(N).fill(START);
let button = 0;

const thoughts = [
  (c, toCall, pot) => `I hold **${c.join(" ")}**. Facing ${toCall} into a pot of ${pot}, I'm getting ${(pot / Math.max(1, toCall)).toFixed(1)}:1.\n\nVillain's range from this position is fairly wide; my hand has decent equity against it, and position matters here.`,
  (c) => `${c.join(" ")} — a hand that plays well post-flop. The table has been passive, so a raise should take it down often enough.\n\nIf called, I'll have initiative on most boards.`,
  (c, toCall) => `Pot odds aren't great for ${toCall} more. My ${c.join("")} is dominated by a lot of continuing range here. Folding is fine; no need to hero call.`,
  () => `Board texture is dry. Opponent checked twice, which caps their range. A small bet extracts value from worse pairs and denies equity to overcards.`,
];

for (let h = 1; h <= HANDS; h++) {
  const live = stacks.map((s) => s > 0);
  if (live.filter(Boolean).length < 2) break;
  const nextLive = (from) => { let i = from; do { i = (i + 1) % N; } while (!live[i]); return i; };
  button = nextLive(button);
  const sbSeat = nextLive(button), bbSeat = nextLive(sbSeat);
  const deck = [];
  for (const r of RANKS) for (const s of SUITS) deck.push(r + s);
  for (let i = deck.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [deck[i], deck[j]] = [deck[j], deck[i]]; }
  const hole = {};
  for (let i = 0; i < N; i++) if (live[i]) hole[String(i)] = [deck.pop(), deck.pop()];
  const startStacks = stacks.slice();
  emit({ type: "hand_start", handNumber: h, buttonSeat: button, smallBlindSeat: sbSeat, bigBlindSeat: bbSeat, smallBlind: SB, bigBlind: BB, ante: 0, startingStacks: startStacks, holeCardsBySeat: hole, deckSeed: Math.floor(rnd() * 1e9) });

  const bets = Array(N).fill(0);
  const committed = Array(N).fill(0);
  const folded = new Set(stacks.map((s, i) => (s > 0 ? -1 : i)).filter((i) => i >= 0));
  const allIn = new Set();
  const put = (i, amt) => { const a = Math.min(amt, stacks[i]); stacks[i] -= a; bets[i] += a; committed[i] += a; if (stacks[i] === 0) allIn.add(i); };
  put(sbSeat, SB); put(bbSeat, BB);
  const pot = () => committed.reduce((a, b) => a + b, 0);
  const board = [];
  let handOver = false;

  for (const street of ["preflop", "flop", "turn", "river"]) {
    if (street !== "preflop") {
      bets.fill(0);
      const nc = street === "flop" ? [deck.pop(), deck.pop(), deck.pop()] : [deck.pop()];
      board.push(...nc);
      emit({ type: "street_deal", handNumber: h, street, newCards: nc, boardCards: board.slice(), pot: pot(), stacks: stacks.slice() });
    }
    const canAct = () => [...Array(N).keys()].filter((i) => !folded.has(i) && !allIn.has(i));
    if (canAct().length < 2 && Math.max(...bets) <= Math.max(...canAct().map((i) => bets[i]), 0)) continue;
    let actor = street === "preflop" ? nextLive(bbSeat) : nextLive(button);
    let toActCount = canAct().length;
    let guard = 0;
    while (toActCount > 0 && guard++ < 40) {
      if (folded.has(actor) || allIn.has(actor)) { actor = (actor + 1) % N; continue; }
      const maxBet = Math.max(...bets);
      const toCall = maxBet - bets[actor];
      const r = rnd();
      let action, amount;
      if (toCall === 0) {
        if (r < 0.62) action = "check";
        else { action = maxBet === 0 ? "bet" : "raise"; amount = Math.max(BB, Math.round((pot() * (0.4 + rnd() * 0.6)) / 10) * 10) + maxBet; }
      } else if (r < 0.34) action = "fold";
      else if (r < 0.82) { action = "call"; amount = Math.min(toCall, stacks[actor]); }
      else { action = "raise"; amount = maxBet * (2 + Math.floor(rnd() * 2)) + (rnd() < 0.3 ? pot() : 0); }
      if ((action === "raise" || action === "bet") && amount - bets[actor] >= stacks[actor]) { action = "all_in"; amount = stacks[actor] + bets[actor]; }
      if (rnd() < 0.04 && stacks[actor] > 0) { action = "all_in"; amount = stacks[actor] + bets[actor]; }

      const steps = [];
      const usesBash = actor % 2 === 0 && rnd() < 0.3;
      const c = hole[String(actor)];
      const think = pick(thoughts)(c, toCall, pot());
      const input = ctx[actor] + 800 + Math.floor(rnd() * 600);
      if (usesBash) {
        const iters = 20000;
        const eq = (30 + rnd() * 50).toFixed(1);
        steps.push({
          stepNumber: 1,
          reasoningText: `Let me estimate equity with a quick Monte Carlo against a reasonable range before committing chips.`,
          toolCalls: [{
            toolName: "bash",
            args: { command: `python3 equity.py --hero ${c.join("")} --board "${board.join("")}" --villains ${canAct().length - 1} --iters ${iters}` },
            result: rnd() < 0.1
              ? { stdout: "", stderr: "Traceback (most recent call last):\n  File \"equity.py\", line 3, in <module>\n    import eval7\nModuleNotFoundError: No module named 'eval7'", exitCode: 1 }
              : { stdout: `simulations: ${iters}\nhero equity: ${eq}%\nwin: ${(eq - 2).toFixed(1)}%  tie: 2.0%\n` + Array.from({ length: rnd() < 0.3 ? 30 : 2 }, (_, k) => `  bucket ${k}: ${(rnd() * 100).toFixed(2)}%`).join("\n"), stderr: "", exitCode: 0 },
            durationMs: 300 + Math.floor(rnd() * 1500),
          }],
          usage: { inputTokens: input, cacheReadTokens: Math.floor(input * 0.85), outputTokens: 140, reasoningTokens: 220 },
          durationMs: 2100 + Math.floor(rnd() * 2000),
        });
      }
      steps.push({
        stepNumber: steps.length + 1,
        reasoningText: think,
        text: `${action}${amount != null ? ` ${amount}` : ""}`,
        usage: { inputTokens: input + (usesBash ? 400 : 0), cacheReadTokens: Math.floor(input * (0.7 + rnd() * 0.25)), cacheWriteTokens: 400, outputTokens: 60 + Math.floor(rnd() * 200), reasoningTokens: Math.floor(rnd() * 900) },
        durationMs: 1200 + Math.floor(rnd() * 5000),
      });
      const trimmed = ctx[actor] > 110000;
      const before = ctx[actor];
      if (trimmed) ctx[actor] = 58000;
      emit({
        type: "decision", handNumber: h, street, seat: actor,
        legalActions: toCall === 0
          ? { check: true, [maxBet === 0 ? "bet" : "raise"]: { min: maxBet + BB, max: stacks[actor] + bets[actor] } }
          : { fold: true, call: Math.min(toCall, stacks[actor]), raise: { min: maxBet * 2, max: stacks[actor] + bets[actor] } },
        promptDelta: `== Hand ${h} · ${street.toUpperCase()} ==\nYour seat: ${actor} | Hole cards: ${c.join(" ")}\nBoard: ${board.join(" ") || "(none)"}\nPot: ${pot()} | To call: ${toCall} | Your stack: ${stacks[actor]}\nStacks: ${stacks.map((s, i) => `S${i}=${s}`).join(" ")}\n\nRespond with a single action.`,
        contextTokensBefore: before,
        contextTrimmed: trimmed ? { trimmedThroughHand: h - 3, tokensBefore: before, tokensAfter: 58000 } : null,
        steps,
        chosenAction: { action, ...(amount != null ? { amount } : {}) },
        illegalActionRetries: rnd() < 0.05 ? 1 : 0,
        fallbackReason: rnd() < 0.02 ? "model returned unparseable action; defaulted to check/fold" : null,
        totalDurationMs: steps.reduce((a, s) => a + s.durationMs, 0),
      });
      ctx[actor] += 1800 + Math.floor(rnd() * 1500);

      if (action === "fold") folded.add(actor);
      else if (action === "call") put(actor, toCall);
      else if (action !== "check") {
        put(actor, amount - bets[actor]);
        toActCount = canAct().length + (allIn.has(actor) ? 1 : 0);
      }
      emit({ type: "action", handNumber: h, street, seat: actor, action, ...(amount != null ? { amount } : {}), potAfter: pot(), stacksAfter: stacks.slice(), betsAfter: bets.slice(), boardCards: board.slice(), foldedSeats: [...folded].filter((i) => live[i]), allInSeats: [...allIn] });
      toActCount--;
      if (stacks.filter((_, i) => live[i] && !folded.has(i)).length === 1) { handOver = true; break; }
      actor = (actor + 1) % N;
    }
    if (handOver) break;
  }
  while (!handOver && board.length < 5) board.push(deck.pop());

  const contenders = [...Array(N).keys()].filter((i) => live[i] && !folded.has(i));
  const winner = pick(contenders);
  const total = pot();
  stacks[winner] += total;
  const payoffs = {};
  for (let i = 0; i < N; i++) if (live[i]) payoffs[String(i)] = stacks[i] - startStacks[i];
  const showdown = contenders.length > 1;
  const shown = {};
  if (showdown) for (const i of contenders) shown[String(i)] = hole[String(i)];
  const ev = allIn.size && showdown ? Object.fromEntries(Object.entries(payoffs).map(([k, v]) => [k, contenders.includes(Number(k)) ? Math.round(v * 0.4 + (rnd() - 0.5) * total * 0.3) : v])) : undefined;
  emit({
    type: "hand_end", handNumber: h, boardCards: board.slice(), holeCardsBySeat: hole, shownCardsBySeat: shown,
    winners: [winner], potTotal: total, payoffsBySeat: payoffs, ...(ev ? { allInEvPayoffsBySeat: ev } : {}),
    endingStacks: stacks.slice(),
    phh: `variant = "NT"\nantes = [0]\nblinds_or_straddles = [${SB}, ${BB}]\nstarting_stacks = [${startStacks.join(", ")}]\nactions = [ ... ]\n`,
  });
}

emit({ type: "run_end", completedAt: new Date().toISOString(), handsPlayed: events.filter((e) => e.type === "hand_end").length, totalDurationMs: 3_400_000 });
fs.mkdirSync(path.join(outDir), { recursive: true });
fs.writeFileSync(path.join(outDir, "events.jsonl"), events.map((e) => JSON.stringify(e)).join("\n") + "\n");
console.log(`wrote ${events.length} events → ${path.join(outDir, "events.jsonl")}`);
