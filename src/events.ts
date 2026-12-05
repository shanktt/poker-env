/**
 * Replay-ready `events.jsonl` schema. Seats are 1-based table seat numbers; per-seat maps are
 * keyed by seat number. Every action carries the full public state after it, so a viewer can
 * step through a run without reconstructing anything.
 */
import type { Card, LegalActions } from './engine/types.ts';

export type SeatMap<T> = Record<number, T>;
export type PublicAction = 'fold' | 'check' | 'call' | 'bet' | 'raise';
export type FallbackReason = 'illegal_action' | 'infra_error' | 'max_steps';

export interface SeatInfo {
  seat: number;
  displayName: string;
  label: string;
  provider: string;
  model: string;
  reasoningEffort: string | null;
  enableBash: boolean;
  context: { highWatermarkTokens: number; lowWatermarkTokens: number };
}

export interface RunStartEvent {
  type: 'run_start';
  runId: string;
  startedAt: string;
  config: unknown;
  seats: SeatInfo[];
}

export interface HandStartEvent {
  type: 'hand_start';
  handNumber: number;
  buttonSeat: number;
  smallBlindSeat: number;
  bigBlindSeat: number;
  smallBlind: number;
  bigBlind: number;
  ante: number;
  startingStacks: SeatMap<number>;
  holeCardsBySeat: SeatMap<Card[]>;
  deckSeed: number;
}

export interface StreetDealEvent {
  type: 'street_deal';
  handNumber: number;
  street: 'flop' | 'turn' | 'river';
  newCards: Card[];
  boardCards: Card[];
  pot: number;
  stacks: SeatMap<number>;
}

export interface StepUsage {
  inputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  outputTokens: number;
  reasoningTokens: number;
}

export interface ToolCallRecord {
  toolName: string;
  args: unknown;
  result: unknown;
  durationMs: number;
}

export interface StepRecord {
  stepNumber: number;
  reasoningText: string | null;
  text: string;
  toolCalls: ToolCallRecord[];
  usage: StepUsage;
  durationMs: number;
  rawRequest?: unknown;
  rawResponse?: unknown;
}

export interface ChosenAction {
  action: PublicAction;
  amount: number | null;
}

export interface ContextTrim {
  trimmedThroughHand: number;
  tokensBefore: number;
  tokensAfter: number;
}

export interface DecisionEvent {
  type: 'decision';
  handNumber: number;
  street: string;
  seat: number;
  legalActions: LegalActions;
  promptDelta: string;
  contextTokensBefore: number;
  contextTrimmed: ContextTrim | null;
  steps: StepRecord[];
  chosenAction: ChosenAction;
  illegalActionRetries: number;
  fallbackReason: FallbackReason | null;
  /** Infra error message when fallbackReason is infra_error. */
  error: string | null;
  totalDurationMs: number;
}

export interface ActionEvent {
  type: 'action';
  handNumber: number;
  street: string;
  seat: number;
  action: PublicAction;
  /** call: chips added; bet/raise: total "to" amount; fold/check: null. */
  amount: number | null;
  allIn: boolean;
  potAfter: number;
  stacksAfter: SeatMap<number>;
  betsAfter: SeatMap<number>;
  boardCards: Card[];
  foldedSeats: number[];
  allInSeats: number[];
}

export interface HandEndEvent {
  type: 'hand_end';
  handNumber: number;
  boardCards: Card[];
  holeCardsBySeat: SeatMap<Card[]>;
  shownCardsBySeat: SeatMap<Card[]>;
  winners: number[];
  potTotal: number;
  payoffsBySeat: SeatMap<number>;
  allInEvPayoffsBySeat: SeatMap<number>;
  endingStacks: SeatMap<number>;
  phh: string;
}

export interface RunEndEvent {
  type: 'run_end';
  completedAt: string;
  handsPlayed: number;
  totalDurationMs: number;
}

/** Events every seat may (after censoring) observe. */
export type TableEvent = HandStartEvent | StreetDealEvent | ActionEvent | HandEndEvent;
export type RunEvent = RunStartEvent | TableEvent | DecisionEvent | RunEndEvent;
