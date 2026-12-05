export type SeatKeyed<T> = Record<string, T>;
export type SeatNumbers = number[] | SeatKeyed<number>;

export interface SeatConfig {
  seat: number;
  displayName: string;
  label: string;
  provider: string;
  model: string;
  reasoningEffort?: string | null;
  enableBash?: boolean;
  context?: { highWatermarkTokens?: number; lowWatermarkTokens?: number };
}

export interface RunStartEvent {
  type: "run_start";
  runId: string;
  startedAt: string;
  config: Record<string, unknown>;
  seats: SeatConfig[];
}

export interface HandStartEvent {
  type: "hand_start";
  handNumber: number;
  buttonSeat: number;
  smallBlindSeat: number;
  bigBlindSeat: number;
  smallBlind: number;
  bigBlind: number;
  ante: number;
  startingStacks: SeatNumbers;
  holeCardsBySeat: SeatKeyed<string[]>;
  deckSeed?: number | string;
}

export interface StreetDealEvent {
  type: "street_deal";
  handNumber: number;
  street: "flop" | "turn" | "river";
  newCards: string[];
  boardCards: string[];
  pot: number;
  stacks: SeatNumbers;
}

export interface ToolCall {
  toolName: string;
  args: unknown;
  result: unknown;
  durationMs?: number;
}

export interface StepUsage {
  inputTokens?: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  outputTokens?: number;
  reasoningTokens?: number;
}

export interface DecisionStep {
  stepNumber: number;
  reasoningText?: string | null;
  text?: string;
  toolCalls?: ToolCall[];
  usage?: StepUsage;
  durationMs?: number;
}

export interface DecisionEvent {
  type: "decision";
  handNumber: number;
  street: string;
  seat: number;
  legalActions: Record<string, unknown>;
  promptDelta: string;
  contextTokensBefore?: number;
  contextTrimmed?: { trimmedThroughHand: number; tokensBefore: number; tokensAfter: number } | null;
  steps: DecisionStep[];
  chosenAction: { action: string; amount?: number | null };
  illegalActionRetries?: number;
  fallbackReason?: string | null;
  error?: string | null;
  totalDurationMs?: number;
}

export interface ActionEvent {
  type: "action";
  handNumber: number;
  street: string;
  seat: number;
  action: string;
  amount?: number | null;
  allIn?: boolean;
  potAfter: number;
  stacksAfter: SeatNumbers;
  betsAfter: SeatNumbers;
  boardCards: string[];
  foldedSeats: number[];
  allInSeats: number[];
}

export interface HandEndEvent {
  type: "hand_end";
  handNumber: number;
  boardCards: string[];
  holeCardsBySeat: SeatKeyed<string[]>;
  shownCardsBySeat: SeatKeyed<string[]>;
  winners: number[];
  potTotal: number;
  payoffsBySeat: SeatKeyed<number>;
  allInEvPayoffsBySeat?: SeatKeyed<number>;
  endingStacks: SeatNumbers;
  phh?: string;
}

export interface RunEndEvent {
  type: "run_end";
  completedAt: string;
  handsPlayed: number;
  totalDurationMs: number;
}

export type PokerEvent =
  | RunStartEvent
  | HandStartEvent
  | StreetDealEvent
  | DecisionEvent
  | ActionEvent
  | HandEndEvent
  | RunEndEvent;

export interface RunSummary {
  runId: string;
  startedAt: string;
  completedAt: string | null;
  handsPlayed: number;
  seatCount: number;
  models: string[];
}

export type NameMode = "anon" | "models";
export type HandFilter = "all" | "showdown" | "allin" | "bigpot" | "bash";
