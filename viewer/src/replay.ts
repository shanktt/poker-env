import type {
  ActionEvent,
  DecisionEvent,
  HandEndEvent,
  HandFilter,
  HandStartEvent,
  PokerEvent,
  RunEndEvent,
  RunStartEvent,
  SeatConfig,
  SeatKeyed,
  StreetDealEvent,
} from "./types";

export type Street = "preflop" | "flop" | "turn" | "river" | "showdown";

export interface TableState {
  street: Street;
  pot: number;
  stacks: number[];
  bets: number[];
  board: string[];
  folded: boolean[];
  allIn: boolean[];
  actor: number | null;
  /** Net result per seat; only set on the hand_end step. */
  deltas: number[] | null;
}

interface StepBase {
  id: number;
  street: Street;
  state: TableState;
}

export type NormalizedHandStart = Omit<HandStartEvent, "startingStacks"> & { startingStacks: number[] };
export type NormalizedStreetDeal = Omit<StreetDealEvent, "stacks"> & { stacks: number[] };
export type NormalizedAction = Omit<ActionEvent, "stacksAfter" | "betsAfter"> & {
  stacksAfter: number[];
  betsAfter: number[];
};
export type NormalizedHandEnd = Omit<HandEndEvent, "endingStacks"> & { endingStacks: number[] };

export type ReplayStep =
  | (StepBase & { kind: "hand_start"; event: NormalizedHandStart })
  | (StepBase & { kind: "deal"; event: NormalizedStreetDeal })
  | (StepBase & { kind: "turn"; seat: number; decision?: DecisionEvent; action?: NormalizedAction })
  | (StepBase & { kind: "hand_end"; event: NormalizedHandEnd });

export interface HandReplay {
  index: number;
  handNumber: number;
  start: NormalizedHandStart;
  end?: NormalizedHandEnd;
  steps: ReplayStep[];
  holeCards: string[][];
  potTotal: number;
  flags: { showdown: boolean; allIn: boolean; bash: boolean; bigPot: boolean };
}

export interface Replay {
  runStart?: RunStartEvent;
  runEnd?: RunEndEvent;
  seatCount: number;
  seats: SeatConfig[];
  hands: HandReplay[];
}

/** Reads seat-keyed records whether keys were serialized as "0" or 0. */
export function bySeat<T>(rec: SeatKeyed<T> | undefined | null, seat: number): T | undefined {
  if (!rec) return undefined;
  return (rec as Record<string | number, T>)[seat] ?? rec[String(seat)];
}

export function normStreet(s: string | undefined): Street {
  const v = (s ?? "").toLowerCase().replace(/[^a-z]/g, "");
  if (v === "flop" || v === "turn" || v === "river" || v === "showdown") return v;
  return "preflop";
}

export type ActionKind = "fold" | "check" | "call" | "bet" | "raise" | "allin" | "other";

export function normAction(a: string | undefined): ActionKind {
  const v = (a ?? "").toLowerCase().replace(/[^a-z]/g, "");
  if (v === "fold" || v === "check" || v === "call" || v === "bet" || v === "raise") return v;
  if (v === "allin" || v === "shove" || v === "jam") return "allin";
  if (v.startsWith("raise")) return "raise";
  return "other";
}

export const ACTION_LABEL: Record<ActionKind, string> = {
  fold: "FOLD",
  check: "CHECK",
  call: "CALL",
  bet: "BET",
  raise: "RAISE",
  allin: "ALL-IN",
  other: "ACT",
};

const ACTION_SHORT: Record<ActionKind, string> = {
  fold: "F",
  check: "X",
  call: "C",
  bet: "B",
  raise: "R",
  allin: "AI",
  other: "·",
};

export function actionVerb(kind: ActionKind, amount?: number, raw?: string): string {
  const amt = amount != null ? ` ${fmtChips(amount)}` : "";
  switch (kind) {
    case "fold": return "folds";
    case "check": return "checks";
    case "call": return `calls${amt}`;
    case "bet": return `bets${amt}`;
    case "raise": return `raises to${amt}`;
    case "allin": return `is all-in${amt}`;
    default: return `${raw ?? "acts"}${amt}`;
  }
}

export function fmtChips(n: number): string {
  return Math.round(n).toLocaleString("en-US");
}

export function fmtSigned(n: number): string {
  if (n === 0) return "±0";
  return (n > 0 ? "+" : "−") + fmtChips(Math.abs(n));
}

export function fmtTokens(n: number): string {
  if (n < 1000) return String(Math.round(n));
  if (n < 100_000) return `${(n / 1000).toFixed(1).replace(/\.0$/, "")}k`;
  if (n < 1_000_000) return `${Math.round(n / 1000)}k`;
  return `${(n / 1_000_000).toFixed(2)}M`;
}

export function fmtMs(ms: number | undefined): string {
  if (ms == null) return "";
  if (ms < 1000) return `${Math.round(ms)}ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
  return `${Math.floor(ms / 60_000)}m ${Math.round((ms % 60_000) / 1000)}s`;
}

export const STREET_LABEL: Record<Street, string> = {
  preflop: "PREFLOP",
  flop: "FLOP",
  turn: "TURN",
  river: "RIVER",
  showdown: "SHOWDOWN",
};

export function stepActionKind(step: ReplayStep): ActionKind | null {
  if (step.kind !== "turn") return null;
  if (step.action?.allIn) return "allin";
  return normAction(step.action?.action ?? step.decision?.chosenAction.action);
}

export function stepAmount(step: ReplayStep): number | undefined {
  if (step.kind !== "turn") return undefined;
  const amt = step.action?.amount ?? step.decision?.chosenAction.amount;
  return amt ?? undefined;
}

export function shortStepLabel(step: ReplayStep): string {
  const kind = stepActionKind(step);
  if (!kind) return "";
  const amt = stepAmount(step);
  const showAmt = amt != null && kind !== "fold" && kind !== "check";
  return `${ACTION_SHORT[kind]}${showAmt ? ` ${compactChips(amt)}` : ""}`;
}

function compactChips(n: number): string {
  return n >= 10_000 ? fmtTokens(n) : String(Math.round(n));
}

export function usedBash(d: DecisionEvent | undefined): number {
  if (!d) return 0;
  let n = 0;
  for (const s of d.steps ?? []) for (const t of s.toolCalls ?? []) if (isBash(t.toolName)) n++;
  return n;
}

export function isBash(toolName: string): boolean {
  return /bash|shell|exec|terminal/i.test(toolName);
}

export function decisionUsage(d: DecisionEvent) {
  let input = 0, cacheRead = 0, cacheWrite = 0, output = 0, reasoning = 0, steps = 0;
  for (const s of d.steps ?? []) {
    steps++;
    input += s.usage?.inputTokens ?? 0;
    cacheRead += s.usage?.cacheReadTokens ?? 0;
    cacheWrite += s.usage?.cacheWriteTokens ?? 0;
    output += s.usage?.outputTokens ?? 0;
    reasoning += s.usage?.reasoningTokens ?? 0;
  }
  // Providers disagree on whether inputTokens includes cache reads; handle both.
  const totalIn = cacheRead > input ? input + cacheRead : input;
  const cachedPct = totalIn > 0 ? cacheRead / totalIn : 0;
  const duration = d.totalDurationMs ?? (d.steps ?? []).reduce((a, s) => a + (s.durationMs ?? 0), 0);
  return { input: totalIn, cacheRead, cacheWrite, output, reasoning, cachedPct, steps, duration };
}

// ---------------------------------------------------------------------------

function blank(n: number, v: number): number[] {
  return Array.from({ length: n }, () => v);
}

function flags(n: number, seats: number[] | undefined): boolean[] {
  const out = Array.from({ length: n }, () => false);
  for (const s of seats ?? []) if (s >= 0 && s < n) out[s] = true;
  return out;
}

function initialState(e: NormalizedHandStart, n: number): TableState {
  const stacks = e.startingStacks.slice();
  const bets = blank(n, 0);
  let dead = 0;
  if (e.ante > 0) {
    for (let i = 0; i < n; i++) {
      const a = Math.min(e.ante, stacks[i] ?? 0);
      stacks[i] -= a;
      dead += a;
    }
  }
  const post = (seat: number, amt: number) => {
    if (seat < 0 || seat >= n) return;
    const a = Math.min(amt, stacks[seat] ?? 0);
    stacks[seat] -= a;
    bets[seat] += a;
  };
  post(e.smallBlindSeat, e.smallBlind);
  post(e.bigBlindSeat, e.bigBlind);
  return {
    street: "preflop",
    pot: dead + bets.reduce((a, b) => a + b, 0),
    stacks,
    bets,
    board: [],
    folded: blank(n, 0).map(() => false),
    allIn: stacks.map((s, i) => s === 0 && (e.startingStacks[i] ?? 0) > 0),
    actor: null,
    deltas: null,
  };
}

/** Normalizes 1-based/SeatMap events (from poker-env engine) and 0-based array events into uniform 0-based indices. */
function makeSeatNormalizer(runStart?: RunStartEvent, firstHand?: HandStartEvent) {
  let order: number[];
  if (runStart?.seats?.length) {
    order = [...runStart.seats].sort((a, b) => a.seat - b.seat).map((s) => s.seat);
  } else if (firstHand) {
    order = Array.isArray(firstHand.startingStacks)
      ? firstHand.startingStacks.map((_, i) => i)
      : Object.keys(firstHand.startingStacks).map(Number).sort((a, b) => a - b);
  } else {
    order = [];
  }
  const idxOf = new Map(order.map((id, i) => [id, i]));
  const toIdx = (id: number) => idxOf.get(id) ?? id;
  const toArr = (v: number[] | SeatKeyed<number> | undefined, fallbackLen: number): number[] => {
    if (!v) return blank(fallbackLen, 0);
    if (Array.isArray(v)) return v.slice();
    return order.map((id) => (v as Record<string | number, number>)[id] ?? v[String(id)] ?? 0);
  };
  const remap = <T>(rec: SeatKeyed<T> | undefined): SeatKeyed<T> => {
    const out: SeatKeyed<T> = {};
    if (!rec) return out;
    for (const [k, val] of Object.entries(rec)) {
      const idx = idxOf.get(Number(k));
      out[String(idx ?? k)] = val;
    }
    return out;
  };
  return { seatCount: order.length, order, toIdx, toArr, remap };
}

export function buildReplay(events: PokerEvent[]): Replay {
  const runStart = events.find((e): e is RunStartEvent => e.type === "run_start");
  const runEnd = events.find((e): e is RunEndEvent => e.type === "run_end");
  const firstHand = events.find((e): e is HandStartEvent => e.type === "hand_start");
  const norm = makeSeatNormalizer(runStart, firstHand);
  const seatCount = norm.seatCount;
  const seats: SeatConfig[] = Array.from({ length: seatCount }, (_, i) => {
    const rawId = norm.order[i];
    const s = runStart?.seats?.find((x) => x.seat === rawId) ?? runStart?.seats?.[i];
    return s ? { ...s, seat: i } : { seat: i, displayName: `Seat ${i + 1}`, label: `Seat ${i + 1}`, provider: "", model: "" };
  });

  const hands: HandReplay[] = [];
  let hand: HandReplay | null = null;
  let state: TableState | null = null;
  let pending: DecisionEvent | null = null;
  let nextId = 0;

  type NewStep = ReplayStep extends infer S ? (S extends ReplayStep ? Omit<S, "id"> : never) : never;
  const push = (step: NewStep) => {
    hand!.steps.push({ ...step, id: nextId++ } as ReplayStep);
  };
  const flushPending = () => {
    if (pending && hand && state) {
      push({ kind: "turn", seat: pending.seat, decision: pending, street: normStreet(pending.street), state: { ...state, actor: pending.seat, deltas: null } });
    }
    pending = null;
  };

  for (const ev of events) {
    switch (ev.type) {
      case "hand_start": {
        flushPending();
        const stacks = norm.toArr(ev.startingStacks, seatCount);
        const n = stacks.length || seatCount;
        const normalized: NormalizedHandStart = {
          ...ev,
          buttonSeat: norm.toIdx(ev.buttonSeat),
          smallBlindSeat: norm.toIdx(ev.smallBlindSeat),
          bigBlindSeat: norm.toIdx(ev.bigBlindSeat),
          startingStacks: stacks,
          holeCardsBySeat: norm.remap(ev.holeCardsBySeat),
        };
        state = initialState(normalized, n);
        hand = {
          index: hands.length,
          handNumber: normalized.handNumber,
          start: normalized,
          steps: [],
          holeCards: Array.from({ length: n }, (_, i) => bySeat(normalized.holeCardsBySeat, i) ?? []),
          potTotal: 0,
          flags: { showdown: false, allIn: false, bash: false, bigPot: false },
        };
        hands.push(hand);
        push({ kind: "hand_start", event: normalized, street: "preflop", state });
        break;
      }
      case "street_deal": {
        if (!hand || !state) break;
        flushPending();
        const street = normStreet(ev.street);
        const prev: TableState = state;
        const stacks = ev.stacks ? norm.toArr(ev.stacks, prev.stacks.length) : prev.stacks;
        const normalized: NormalizedStreetDeal = { ...ev, stacks };
        state = {
          ...prev,
          street,
          pot: ev.pot,
          stacks,
          bets: blank(prev.bets.length, 0),
          board: ev.boardCards.slice(),
          actor: null,
        };
        push({ kind: "deal", event: normalized, street, state });
        break;
      }
      case "decision": {
        if (!hand || !state) break;
        flushPending();
        pending = { ...ev, seat: norm.toIdx(ev.seat) };
        if (usedBash(ev) > 0) hand.flags.bash = true;
        break;
      }
      case "action": {
        if (!hand || !state) break;
        const seat = norm.toIdx(ev.seat);
        const decision: DecisionEvent | undefined =
          pending && pending.seat === seat ? pending : undefined;
        if (!decision) flushPending();
        pending = null;
        const n: number = state.stacks.length;
        const prev: TableState = state;
        const stacksAfter = norm.toArr(ev.stacksAfter, n);
        const betsAfter = norm.toArr(ev.betsAfter, n);
        const foldedSeats = (ev.foldedSeats ?? []).map(norm.toIdx);
        const allInSeats = (ev.allInSeats ?? []).map(norm.toIdx);
        const normalized: NormalizedAction = { ...ev, seat, stacksAfter, betsAfter, foldedSeats, allInSeats };
        state = {
          ...prev,
          street: normStreet(ev.street),
          pot: ev.potAfter,
          stacks: stacksAfter,
          bets: betsAfter,
          board: ev.boardCards?.slice() ?? prev.board,
          folded: flags(n, foldedSeats),
          allIn: flags(n, allInSeats),
          actor: seat,
        };
        if (allInSeats.length || ev.allIn || normAction(ev.action) === "allin") hand.flags.allIn = true;
        push({ kind: "turn", seat, decision, action: normalized, street: state.street, state });
        break;
      }
      case "hand_end": {
        if (!hand || !state) break;
        flushPending();
        const prev: TableState = state;
        const n: number = prev.stacks.length;
        const normalized: NormalizedHandEnd = {
          ...ev,
          holeCardsBySeat: norm.remap(ev.holeCardsBySeat),
          shownCardsBySeat: norm.remap(ev.shownCardsBySeat),
          payoffsBySeat: norm.remap(ev.payoffsBySeat),
          allInEvPayoffsBySeat: ev.allInEvPayoffsBySeat ? norm.remap(ev.allInEvPayoffsBySeat) : undefined,
          winners: (ev.winners ?? []).map(norm.toIdx),
          endingStacks: norm.toArr(ev.endingStacks, n),
        };
        const deltas = Array.from({ length: n }, (_, i) => bySeat(normalized.payoffsBySeat, i) ?? 0);
        state = {
          ...prev,
          street: "showdown",
          pot: normalized.potTotal,
          stacks: normalized.endingStacks,
          bets: blank(n, 0),
          board: normalized.boardCards.slice(),
          actor: null,
          deltas,
        };
        hand.end = normalized;
        hand.potTotal = normalized.potTotal;
        const shown = Array.from({ length: n }, (_, i) => bySeat(normalized.shownCardsBySeat, i)).filter((c) => c && c.length);
        hand.flags.showdown = shown.length >= 2;
        for (let i = 0; i < n; i++) {
          const c = bySeat(normalized.holeCardsBySeat, i);
          if (c?.length && !hand.holeCards[i]?.length) hand.holeCards[i] = c;
        }
        push({ kind: "hand_end", event: normalized, street: "showdown", state });
        hand = null;
        state = null;
        break;
      }
    }
  }
  flushPending();

  // "Big pot" is relative to the run: top quartile, and at least 10 big blinds.
  const pots = hands.filter((h) => h.end).map((h) => h.potTotal).sort((a, b) => a - b);
  const q3 = pots.length ? pots[Math.floor(pots.length * 0.75)] : Infinity;
  for (const h of hands) {
    h.flags.bigPot = h.end != null && h.potTotal >= q3 && h.potTotal >= h.start.bigBlind * 10;
  }

  return { runStart, runEnd, seatCount, seats, hands };
}

// --- seat conversation trace -------------------------------------------------------

/** Mirrors `buildInstructions` in src/harness/agent.ts. */
export function buildInstructions(displayName: string, enableBash: boolean, anonymizeSeats = true): string {
  return [
    `You are ${displayName}, a player in a No-Limit Texas Hold'em cash game against other AI agents.`,
    'Your objective is to maximize your expected chip winnings (EV) over many hands. Every chip counts the same; there are no prizes for survival.',
    '',
    'Rules: standard NLHE. Blinds (and any ante) are posted automatically. Stacks may be topped up between hands per the table rebuy policy.',
    anonymizeSeats
      ? 'Seats are anonymous; other players may adapt to you just as you can adapt to them.'
      : 'Other players may adapt to you just as you can adapt to them.',
    '',
    'Each user message contains everything public that happened since your last turn (actions, board cards, showdowns and results of previous hands),',
    'followed by your current decision: position, hole cards, board, stacks, pot and the exact legal actions.',
    '',
    'Tools:',
    '- submit_action(action, amount?): action is one of fold | check | call | bet | raise | all_in. For bet/raise, amount is the TOTAL',
    '  you are putting in this street ("raise to"), within the legal min/max shown. An illegal action is rejected with the legal options; fix it and resubmit.',
    ...(enableBash
      ? [
          '- bash(command): runs in your private workspace. history.log is the readable history of everything you have seen; history.jsonl is the',
          '  same as structured JSON lines; scratch/ persists between turns for your own notes, opponent models or scripts. Use it whenever it helps.',
        ]
      : []),
    '',
    'You must finish every turn by calling submit_action exactly once with a legal action.',
  ].join('\n');
}

/** Mirrors `trimNotice` in src/harness/context.ts. */
export const trimNotice = (throughHand: number) =>
  `Earlier context (Hands 1–${throughHand}) was trimmed to stay within your context budget. Full visible hand ` +
  'history remains on disk in history.log and history.jsonl, and your notes remain in scratch/.';

export interface SeatTurn {
  handIndex: number;
  stepIdx: number;
  handNumber: number;
  street: Street;
  decision: DecisionEvent;
  action?: NormalizedAction;
}

export interface ActiveSeatTurn extends SeatTurn {
  isCurrent: boolean;
  reasoningPruned: boolean;
}

export interface SeatTrace {
  systemPrompt: string;
  trimmedThroughHand: number;
  trimmedTurns: SeatTurn[];
  activeTurns: ActiveSeatTurn[];
}

/** Reconstructs the conversation `seat`'s agent held going into step `stepId` of hand `handIndex`. */
export function buildSeatTrace(replay: Replay, handIndex: number, stepId: number, seat: number): SeatTrace {
  const cfg = replay.seats[seat];
  const anonymize = (replay.runStart?.config.anonymizeSeats as boolean | undefined) ?? true;
  const systemPrompt = buildInstructions(cfg.displayName, cfg.enableBash ?? false, anonymize);

  const turns: SeatTurn[] = [];
  let trimmedThroughHand = 0;
  let trimStepId = -1;
  for (const hand of replay.hands.slice(0, handIndex + 1)) {
    hand.steps.forEach((s, stepIdx) => {
      if (s.kind !== "turn" || s.seat !== seat || !s.decision || s.id > stepId) return;
      turns.push({ handIndex: hand.index, stepIdx, handNumber: hand.handNumber, street: s.street, decision: s.decision, action: s.action });
      if (s.decision.contextTrimmed) {
        trimmedThroughHand = s.decision.contextTrimmed.trimmedThroughHand;
        trimStepId = s.id;
      }
    });
  }
  const idOf = (t: SeatTurn) => replay.hands[t.handIndex].steps[t.stepIdx].id;
  return {
    systemPrompt,
    trimmedThroughHand,
    trimmedTurns: turns.filter((t) => t.handNumber <= trimmedThroughHand),
    activeTurns: turns
      .filter((t) => t.handNumber > trimmedThroughHand)
      .map((t) => ({ ...t, isCurrent: idOf(t) === stepId, reasoningPruned: idOf(t) < trimStepId })),
  };
}

export function matchesFilter(h: HandReplay, f: HandFilter): boolean {
  switch (f) {
    case "all": return true;
    case "showdown": return h.flags.showdown;
    case "allin": return h.flags.allIn;
    case "bigpot": return h.flags.bigPot;
    case "bash": return h.flags.bash;
  }
}

export function roleOf(h: HandReplay, seat: number): string | null {
  const s = h.start;
  if (s.buttonSeat === seat) return s.smallBlindSeat === seat ? "BTN/SB" : "BTN";
  if (s.smallBlindSeat === seat) return "SB";
  if (s.bigBlindSeat === seat) return "BB";
  return null;
}

/**
 * Hole-card visibility. God view sees everything; a seat POV sees only its own
 * cards until the hand_end step reveals what was legally shown.
 */
export function canSeeCards(step: ReplayStep, seat: number, pov: number | null): boolean {
  if (pov === null || pov === seat) return true;
  return step.kind === "hand_end" && (bySeat(step.event.shownCardsBySeat, seat)?.length ?? 0) > 0;
}

export function parseNdjson(text: string): PokerEvent[] {
  const trimmed = text.trim();
  if (trimmed.startsWith("[")) {
    try { return JSON.parse(trimmed) as PokerEvent[]; } catch { /* fall through to NDJSON */ }
  }
  const out: PokerEvent[] = [];
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    try { out.push(JSON.parse(line)); } catch { /* skip partial line */ }
  }
  return out;
}
