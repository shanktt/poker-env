/** Per-seat censored views: history.log / history.jsonl writers and the turn-delta prompt builder. */
import type { ActionEvent, HandEndEvent, HandStartEvent, SeatMap, StreetDealEvent, TableEvent } from '../events.ts';
import type { Card, LegalActions } from './types.ts';

export interface DecisionView {
  handNumber: number;
  street: string;
  seat: number;
  positions: SeatMap<string>;
  holeCards: Card[];
  boardCards: Card[];
  pot: number;
  stacks: SeatMap<number>;
  bets: SeatMap<number>;
  foldedSeats: number[];
  allInSeats: number[];
  legalActions: LegalActions;
}

/** Where a seat's history files live (a BashBackend satisfies this). */
export interface SeatWorkspace {
  appendFile(relPath: string, content: string): Promise<void>;
}

const cards = (cs: Card[]) => `[${cs.join(' ')}]`;
const signed = (n: number) => (n > 0 ? `+${n}` : `${n}`);
const seatsOf = <T>(map: SeatMap<T>) => Object.keys(map).map(Number);

/** Strip everything `seat` could not legally have seen (other hole cards, deck seed, PHH). */
export function censorEvent(event: TableEvent, seat: number): object {
  switch (event.type) {
    case 'hand_start': {
      const { holeCardsBySeat, deckSeed, ...rest } = event;
      return { ...rest, yourSeat: seat, yourHoleCards: holeCardsBySeat[seat] ?? null };
    }
    case 'hand_end': {
      const { holeCardsBySeat, allInEvPayoffsBySeat, phh, ...rest } = event;
      return rest;
    }
    default:
      return event;
  }
}

export function describeLegalActions(legal: LegalActions): string {
  const options = [
    legal.canFold && 'fold',
    legal.canCheck && 'check',
    legal.callAmount > 0 && `call ${legal.callAmount}`,
    legal.canBetOrRaise &&
      `${legal.currentBet > 0 ? 'raise' : 'bet'} (amount = total to, ${legal.minRaiseTo}..${legal.maxRaiseTo})`,
    (legal.canBetOrRaise || legal.callAmount > 0) && 'all_in',
  ];
  return options.filter(Boolean).join(' | ');
}

export class SeatView {
  private pending: string[] = [];

  constructor(
    readonly seat: number,
    private names: SeatMap<string>,
    private workspace: SeatWorkspace,
  ) {}

  private name(seat: number) {
    return seat === this.seat ? `${this.names[seat]} (you)` : this.names[seat];
  }

  async observe(event: TableEvent): Promise<void> {
    const text = this.render(event);
    this.pending.push(text);
    await this.workspace.appendFile('history.log', `${text}\n`);
    await this.workspace.appendFile('history.jsonl', `${JSON.stringify(censorEvent(event, this.seat))}\n`);
  }

  /** Everything observed since the last turn, followed by the current decision snapshot. */
  takeTurnPrompt(view: DecisionView): string {
    const delta = this.pending.join('\n');
    this.pending = [];
    return `${delta}\n\n${this.renderDecision(view)}`;
  }

  private render(event: TableEvent): string {
    switch (event.type) {
      case 'hand_start':
        return this.renderHandStart(event);
      case 'street_deal':
        return this.renderDeal(event);
      case 'action':
        return this.renderAction(event);
      case 'hand_end':
        return this.renderHandEnd(event);
    }
  }

  private renderHandStart(e: HandStartEvent): string {
    const lines = [
      `\n*** HAND #${e.handNumber} *** NLHE ${e.smallBlind}/${e.bigBlind}${e.ante ? ` ante ${e.ante}` : ''} - Button: ${this.names[e.buttonSeat]}`,
      ...seatsOf(e.startingStacks).map((s) => `${this.name(s)}: ${e.startingStacks[s]} in chips`),
    ];
    if (e.ante) lines.push(`All players post ante ${e.ante}`);
    lines.push(
      `${this.names[e.smallBlindSeat]}: posts small blind ${e.smallBlind}`,
      `${this.names[e.bigBlindSeat]}: posts big blind ${e.bigBlind}`,
      '*** HOLE CARDS ***',
    );
    const hole = e.holeCardsBySeat[this.seat];
    lines.push(hole ? `Dealt to ${this.name(this.seat)} ${cards(hole)}` : `(${this.names[this.seat]} is not in this hand)`);
    return lines.join('\n');
  }

  private renderDeal(e: StreetDealEvent): string {
    const previous = e.boardCards.slice(0, -e.newCards.length);
    const shown = previous.length ? `${cards(previous)} ${cards(e.newCards)}` : cards(e.newCards);
    return `*** ${e.street.toUpperCase()} *** ${shown} (pot ${e.pot})`;
  }

  private renderAction(e: ActionEvent): string {
    const verb = {
      fold: 'folds',
      check: 'checks',
      call: `calls ${e.amount}`,
      bet: `bets ${e.amount}`,
      raise: `raises to ${e.amount}`,
    }[e.action];
    return `${this.name(e.seat)}: ${verb}${e.allIn ? ' and is all-in' : ''}`;
  }

  private renderHandEnd(e: HandEndEvent): string {
    const lines: string[] = [];
    const shown = seatsOf(e.shownCardsBySeat);
    if (shown.length) {
      lines.push('*** SHOWDOWN ***', ...shown.map((s) => `${this.name(s)}: shows ${cards(e.shownCardsBySeat[s])}`));
    }
    lines.push(
      '*** SUMMARY ***',
      `Total pot ${e.potTotal}${e.boardCards.length ? ` | Board ${cards(e.boardCards)}` : ''}`,
      `Winner(s): ${e.winners.map((s) => this.name(s)).join(', ')}`,
      `Net: ${seatsOf(e.payoffsBySeat).map((s) => `${this.name(s)} ${signed(e.payoffsBySeat[s])}`).join(', ')}`,
    );
    return lines.join('\n');
  }

  private renderDecision(v: DecisionView): string {
    const players = seatsOf(v.stacks).map((s) => {
      const status = v.foldedSeats.includes(s) ? ' folded' : v.allInSeats.includes(s) ? ' all-in' : '';
      return `  ${this.name(s)} [${v.positions[s]}]: stack ${v.stacks[s]}, bet ${v.bets[s]}${status}`;
    });
    return [
      `=== YOUR TURN: Hand #${v.handNumber}, ${v.street.toUpperCase()} ===`,
      `You are ${this.names[v.seat]} (${v.positions[v.seat]}). Hole cards: ${cards(v.holeCards)}`,
      `Board: ${v.boardCards.length ? cards(v.boardCards) : '(none)'}`,
      `Pot (incl. current bets): ${v.pot}`,
      'Players:',
      ...players,
      `To call: ${v.legalActions.callAmount}`,
      `Legal actions: ${describeLegalActions(v.legalActions)}`,
      'Decide, then call submit_action.',
    ].join('\n');
  }
}
