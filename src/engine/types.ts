/** Engine-facing types. Engine seats are compact indices 0..numPlayers-1 in table order. */

export type Card = string; // e.g. "As", "Td"
export type Street = 'preflop' | 'flop' | 'turn' | 'river' | 'showdown';
export type ActionType = 'fold' | 'check' | 'call' | 'bet' | 'raise' | 'all_in';

export interface ActionRequest {
  action: ActionType;
  amount?: number;
}

export interface SidePot {
  amount: number;
  eligibleSeats: number[];
}

export interface LegalActions {
  canFold: boolean;
  canCheck: boolean;
  callAmount: number;
  canBetOrRaise: boolean;
  minRaiseTo: number | null;
  maxRaiseTo: number | null;
  currentBet: number;
  pot: number;
  sidePots: SidePot[];
}

export interface BoardDeal {
  street: 'flop' | 'turn' | 'river';
  newCards: Card[];
  boardCards: Card[];
  pot: number;
  stacks: number[];
}

export interface Snapshot {
  handOver: boolean;
  street: Street;
  actorSeat: number | null;
  legalActions: LegalActions | null;
  boardCards: Card[];
  stacks: number[];
  bets: number[];
  foldedSeats: number[];
  allInSeats: number[];
  holeCardsBySeat: Card[][];
  /** Board deals that happened while producing this snapshot (several on an all-in runout). */
  deals: BoardDeal[];
  // Present only when handOver:
  payoffs?: number[];
  endingStacks?: number[];
  shownCards?: Record<string, Card[]>;
  winners?: number[];
  potTotal?: number;
  phh?: string;
  allInEvPayoffs?: number[];
}

export interface StartHandParams {
  numPlayers: number;
  stacks: number[];
  buttonSeat: number;
  smallBlind: number;
  bigBlind: number;
  ante: number;
  deckCards: Card[];
}

export type ApplyResult =
  | { ok: true; snapshot: Snapshot }
  | { ok: false; error: string; legalActions: LegalActions };

export interface PokerEngine {
  startHand(params: StartHandParams): Promise<Snapshot>;
  applyAction(request: ActionRequest): Promise<ApplyResult>;
  close(): Promise<void>;
}
