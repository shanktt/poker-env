import { afterAll, describe, expect, it } from 'vitest';
import { PokerKitSidecar } from '../src/engine/pokerkit-sidecar.ts';
import type { ActionRequest, Snapshot } from '../src/engine/types.ts';

const engine = new PokerKitSidecar();
afterAll(() => engine.close());

const ALL = [...'23456789TJQKA'].flatMap((r) => [...'cdhs'].map((s) => r + s));

/** Stack a deck: hole cards dealt round-robin from the SB (pokerkit order), then burn/flop/burn/turn/burn/river. */
function stackDeck(holes: string[][], board: string[], buttonSeat: number): string[] {
  const n = holes.length;
  const order = holes.map((_, i) => (buttonSeat + 1 + i) % n);
  const fixed = [...order.map((s) => holes[s][0]), ...order.map((s) => holes[s][1])];
  const filler = ALL.filter((c) => !fixed.includes(c) && !board.includes(c));
  const [b1, b2, b3, ...rest] = filler;
  return [...fixed, b1, ...board.slice(0, 3), b2, board[3], b3, board[4], ...rest];
}

async function play(snapshot: Snapshot, actions: ActionRequest[]): Promise<Snapshot> {
  for (const a of actions) {
    const res = await engine.applyAction(a);
    if (!res.ok) throw new Error(res.error);
    snapshot = res.snapshot;
  }
  return snapshot;
}

const start = (stacks: number[], buttonSeat: number, holes: string[][], board: string[], blinds = [1, 2]) =>
  engine.startHand({
    numPlayers: stacks.length,
    stacks,
    buttonSeat,
    smallBlind: blinds[0],
    bigBlind: blinds[1],
    ante: 0,
    deckCards: stackDeck(holes, board, buttonSeat),
  });

describe('PokerKit sidecar', () => {
  it('heads-up: button posts SB and acts first preflop, last postflop', async () => {
    let s = await start([100, 100], 1, [['2c', '7d'], ['3h', '8s']], ['Kd', 'Qs', '4c', '9h', 'Jd']);
    expect(s.bets).toEqual([2, 1]); // seat 1 = BTN/SB
    expect(s.actorSeat).toBe(1);
    expect(s.holeCardsBySeat).toEqual([['2c', '7d'], ['3h', '8s']]);
    s = await play(s, [{ action: 'call' }, { action: 'check' }]);
    expect(s.street).toBe('flop');
    expect(s.boardCards).toEqual(['Kd', 'Qs', '4c']);
    expect(s.actorSeat).toBe(0); // BB acts first postflop
  });

  it('multi-way all-in builds side pots and pays each pot to its best eligible hand', async () => {
    const holes = [['As', 'Ah'], ['Ks', 'Kh'], ['Qs', 'Qh']];
    let s = await start([50, 100, 200], 2, holes, ['2c', '7d', '9c', '3s', '4h']);
    // button = seat 2 acts first 3-handed; SB = seat 0 (50 chips), BB = seat 1 (100 chips)
    s = await play(s, [{ action: 'all_in' }, { action: 'call' }, { action: 'call' }]);
    expect(s.handOver).toBe(true);
    expect(s.payoffs).toEqual([100, 0, -100]); // main 150 -> AA, side 100 -> KK, uncalled 100 back to QQ
    expect(s.winners).toEqual([0, 1]);
    expect(s.deals.map((d) => d.street)).toEqual(['flop', 'turn', 'river']);
    expect(s.allInEvPayoffs!.reduce((a, b) => a + b, 0)).toBeCloseTo(0, 0);
    expect(s.allInEvPayoffs![0]).toBeGreaterThan(40); // AA is a big favourite in the main pot
  });

  it('split pot with an odd chip conserves chips', async () => {
    const holes = [['2c', '3d'], ['2d', '3c'], ['4s', '5s']];
    let s = await start([100, 100, 100], 0, holes, ['As', 'Kd', 'Qh', 'Jc', 'Th']);
    // seat 0 (BTN) raises to 5, seat 1 (SB) folds 1 chip, seat 2 (BB) calls -> 11 chips, board plays
    s = await play(s, [{ action: 'raise', amount: 5 }, { action: 'fold' }, { action: 'call' }]);
    s = await play(s, Array(6).fill({ action: 'check' }));
    expect(s.handOver).toBe(true);
    expect(s.potTotal).toBe(11);
    expect(s.winners).toEqual([0, 2]);
    expect(s.payoffs!.reduce((a, b) => a + b, 0)).toBe(0);
    expect([s.payoffs![0], s.payoffs![2]].sort()).toEqual([0, 1]); // 11 split 5/6
    expect(s.payoffs![1]).toBe(-1);
  });

  it('an incomplete all-in raise does not reopen betting for players who already acted', async () => {
    const holes = [['2c', '3d'], ['4h', '5s'], ['7c', '8d']];
    let s = await start([100, 13, 100], 0, holes, ['As', 'Kd', 'Qh', 'Jc', '9h']);
    s = await play(s, [{ action: 'raise', amount: 10 }, { action: 'all_in' }]); // SB shoves to 13 (+3 < min raise 8)
    expect(s.actorSeat).toBe(2);
    expect(s.legalActions!.canBetOrRaise).toBe(true); // BB has not acted on the raise yet
    s = await play(s, [{ action: 'call' }]);
    expect(s.actorSeat).toBe(0);
    expect(s.legalActions).toMatchObject({ callAmount: 3, canBetOrRaise: false });
  });

  it('reveals only cards legally shown at showdown; losers who can muck do', async () => {
    const holes = [['Ah', 'Ad'], ['7c', '2d']]; // seat 0 = BB wins, seat 1 = BTN loses
    let s = await start([100, 100], 1, holes, ['Ks', '9d', '4c', '3h', 'Jc']);
    s = await play(s, [{ action: 'call' }, { action: 'check' }, ...Array(6).fill({ action: 'check' })]);
    expect(s.handOver).toBe(true);
    expect(s.shownCards).toEqual({ 0: ['Ah', 'Ad'] });
    expect(s.holeCardsBySeat[1]).toEqual(['7c', '2d']); // ground truth is still available to the table
    expect(s.phh).toContain("variant = 'NT'");
  });

  it('a hand won by a fold shows nothing', async () => {
    let s = await start([100, 100], 0, [['Ah', 'Ad'], ['7c', '2d']], ['Ks', '9d', '4c', '3h', 'Jc']);
    s = await play(s, [{ action: 'fold' }]);
    expect(s).toMatchObject({ handOver: true, shownCards: {}, winners: [1], payoffs: [-1, 1], foldedSeats: [0] });
  });

  it('rejects illegal actions with structured legal options and keeps running', async () => {
    await start([100, 100, 100], 0, [['2c', '3d'], ['4h', '5s'], ['7c', '8d']], ['As', 'Kd', 'Qh', 'Jc', '9h']);
    const check = await engine.applyAction({ action: 'check' });
    expect(check).toMatchObject({ ok: false, legalActions: { callAmount: 2, minRaiseTo: 4, maxRaiseTo: 100 } });
    const tooBig = await engine.applyAction({ action: 'raise', amount: 500 });
    expect(tooBig.ok).toBe(false);
    if (!tooBig.ok) expect(tooBig.error).toContain('outside [4, 100]');
    const ok = await engine.applyAction({ action: 'raise', amount: 6 });
    expect(ok.ok).toBe(true);
  });
});
