/** Table manager: seats, stacks, button rotation, rebuys, seeded decks, and the hand loop. */
import type {
  ActionEvent,
  ChosenAction,
  DecisionEvent,
  FallbackReason,
  HandEndEvent,
  RunEvent,
  SeatMap,
  TableEvent,
} from '../events.ts';
import { deckSeed, shuffledDeck } from './cards.ts';
import { describeLegalActions, type DecisionView, type SeatView } from './formatting.ts';
import type { ActionRequest, LegalActions, PokerEngine, Snapshot } from './types.ts';

export type RebuyMode = 'auto_topup' | 'auto_rebuy_on_bust' | 'no_rebuy';

export interface TableConfig {
  seed: number;
  smallBlind: number;
  bigBlind: number;
  ante: number;
  startingStack: number;
  rebuyMode: RebuyMode;
}

/** A pending decision handed to an agent. `submit` resolves to null when accepted, else an error message. */
export interface Turn extends DecisionView {
  prompt: string;
  submit(request: ActionRequest): Promise<string | null>;
}

export type AgentDecision = Pick<
  DecisionEvent,
  'contextTokensBefore' | 'contextTrimmed' | 'steps' | 'illegalActionRetries' | 'fallbackReason' | 'error' | 'totalDurationMs'
>;

export interface Decider {
  decide(turn: Turn): Promise<AgentDecision>;
}

export interface TableSeat {
  seat: number;
  decider: Decider;
  view: SeatView;
}

const OTHER_POSITIONS = ['UTG+1', 'UTG+2', 'LJ', 'HJ', 'CO'];

/** Position labels for active seats in table order starting at the button. */
function positionLabels(fromButton: number[]): string[] {
  const n = fromButton.length;
  if (n === 2) return ['BTN/SB', 'BB'];
  const middle = n > 3 ? ['UTG', ...OTHER_POSITIONS.slice(OTHER_POSITIONS.length - (n - 4))] : [];
  return ['BTN', 'SB', 'BB', ...middle];
}

export class Table {
  readonly stacks: SeatMap<number> = {};
  private button: number | null = null;

  constructor(
    private config: TableConfig,
    private engine: PokerEngine,
    private seats: TableSeat[],
    private emit: (event: RunEvent) => Promise<void> | void,
  ) {
    for (const { seat } of seats) this.stacks[seat] = config.startingStack;
  }

  activeSeats(): number[] {
    return this.seats.map((s) => s.seat).filter((s) => this.stacks[s] > 0);
  }

  private applyRebuys() {
    const { rebuyMode, startingStack } = this.config;
    for (const { seat } of this.seats) {
      const stack = this.stacks[seat];
      if (rebuyMode === 'auto_topup' && stack < startingStack) this.stacks[seat] = startingStack;
      if (rebuyMode === 'auto_rebuy_on_bust' && stack === 0) this.stacks[seat] = startingStack;
    }
  }

  private async publish(event: TableEvent) {
    await Promise.all(this.seats.map((s) => s.view.observe(event)));
    await this.emit(event);
  }

  async playHand(handNumber: number): Promise<HandEndEvent> {
    this.applyRebuys();
    const active = this.activeSeats();
    const n = active.length;
    const prev = this.button;
    const buttonIndex = prev === null ? 0 : Math.max(0, active.findIndex((s) => s > prev)); // next active seat, wrapping
    this.button = active[buttonIndex];
    const fromButton = active.map((_, i) => active[(buttonIndex + i) % n]);
    const positions = Object.fromEntries(positionLabels(fromButton).map((p, i) => [fromButton[i], p]));
    const bySeat = <T>(values: T[]): SeatMap<T> => Object.fromEntries(values.map((v, i) => [active[i], v]));
    const compact = (seats: number[]) => seats.map((i) => active[i]);

    const { smallBlind, bigBlind, ante } = this.config;
    const seed = deckSeed(this.config.seed, handNumber);
    let snap = await this.engine.startHand({
      numPlayers: n,
      stacks: active.map((s) => this.stacks[s]),
      buttonSeat: buttonIndex,
      smallBlind,
      bigBlind,
      ante,
      deckCards: shuffledDeck(seed),
    });
    const holeCardsBySeat = bySeat(snap.holeCardsBySeat);
    await this.publish({
      type: 'hand_start',
      handNumber,
      buttonSeat: this.button,
      smallBlindSeat: n === 2 ? fromButton[0] : fromButton[1],
      bigBlindSeat: n === 2 ? fromButton[1] : fromButton[2],
      smallBlind,
      bigBlind,
      ante,
      startingStacks: bySeat(active.map((s) => this.stacks[s])),
      holeCardsBySeat,
      deckSeed: seed,
    });

    const publishDeals = async (s: Snapshot) => {
      for (const d of s.deals) {
        await this.publish({ type: 'street_deal', handNumber, ...d, stacks: bySeat(d.stacks) });
      }
    };
    await publishDeals(snap);

    while (!snap.handOver) {
      const seat = active[snap.actorSeat!];
      const legal = snap.legalActions!;
      const view: DecisionView = {
        handNumber,
        street: snap.street,
        seat,
        positions,
        holeCards: holeCardsBySeat[seat],
        boardCards: snap.boardCards,
        pot: legal.pot,
        stacks: bySeat(snap.stacks),
        bets: bySeat(snap.bets),
        foldedSeats: compact(snap.foldedSeats),
        allInSeats: compact(snap.allInSeats),
        legalActions: legal,
      };
      const tableSeat = this.seats.find((s) => s.seat === seat)!;

      let accepted: { request: ActionRequest; snapshot: Snapshot } | null = null;
      const turn: Turn = {
        ...view,
        prompt: tableSeat.view.takeTurnPrompt(view),
        submit: async (request) => {
          if (accepted) return 'An action was already accepted for this turn.';
          const res = await this.engine.applyAction(request);
          if (!res.ok) return `Illegal action: ${res.error}. Legal actions: ${describeLegalActions(res.legalActions)}`;
          accepted = { request, snapshot: res.snapshot };
          return null;
        },
      };
      const decision = await tableSeat.decider.decide(turn);

      let fallbackReason: FallbackReason | null = null;
      if (!accepted) {
        fallbackReason = decision.fallbackReason ?? 'max_steps';
        await turn.submit({ action: legal.canCheck ? 'check' : 'fold' });
      }
      const { request, snapshot } = accepted!;
      const chosen = resolveAction(request, legal);

      await this.emit({
        type: 'decision',
        handNumber,
        street: snap.street,
        seat,
        legalActions: legal,
        promptDelta: turn.prompt,
        ...decision,
        chosenAction: chosen,
        fallbackReason,
      });
      snap = snapshot;
      const added = chosen.action === 'call' ? chosen.amount! : chosen.amount === null ? 0 : chosen.amount - view.bets[seat];
      const stackAfter = view.stacks[seat] - added;
      const action: ActionEvent = {
        type: 'action',
        handNumber,
        street: view.street,
        seat,
        ...chosen,
        allIn: added > 0 && stackAfter === 0,
        potAfter: view.pot + added,
        stacksAfter: { ...view.stacks, [seat]: stackAfter },
        betsAfter: { ...view.bets, [seat]: view.bets[seat] + added },
        boardCards: view.boardCards,
        foldedSeats: chosen.action === 'fold' ? [...view.foldedSeats, seat].sort((a, b) => a - b) : view.foldedSeats,
        allInSeats: stackAfter === 0 ? [...new Set([...view.allInSeats, seat])].sort((a, b) => a - b) : view.allInSeats,
      };
      await this.publish(action);
      await publishDeals(snap);
    }

    const end: HandEndEvent = {
      type: 'hand_end',
      handNumber,
      boardCards: snap.boardCards,
      holeCardsBySeat,
      shownCardsBySeat: Object.fromEntries(Object.entries(snap.shownCards!).map(([i, c]) => [active[+i], c])),
      winners: compact(snap.winners!),
      potTotal: snap.potTotal!,
      payoffsBySeat: bySeat(snap.payoffs!),
      allInEvPayoffsBySeat: bySeat(snap.allInEvPayoffs!),
      endingStacks: bySeat(snap.endingStacks!),
      phh: snap.phh!,
    };
    for (const s of active) this.stacks[s] = end.endingStacks[s];
    await this.publish(end);
    return end;
  }
}

/** Normalize a submitted request (e.g. all_in) into the public action that was actually taken. */
function resolveAction({ action, amount }: ActionRequest, legal: LegalActions): ChosenAction {
  if (action === 'all_in') {
    if (!legal.canBetOrRaise) return { action: 'call', amount: legal.callAmount };
    amount = legal.maxRaiseTo!;
  }
  if (action === 'bet' || action === 'raise' || action === 'all_in') {
    return { action: legal.currentBet > 0 ? 'raise' : 'bet', amount: amount! };
  }
  return { action, amount: action === 'call' ? legal.callAmount : null };
}
