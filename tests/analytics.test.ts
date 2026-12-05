import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { analyzeRuns, formatStatsTable } from '../src/analytics.ts';

/** Two hand-crafted hands with hand-computed expected stats (only fields analytics reads). */
function events() {
  const start = (handNumber: number, holeCardsBySeat: Record<number, string[]>) => ({
    type: 'hand_start', handNumber, bigBlind: 2, startingStacks: { 1: 200, 2: 200, 3: 200 }, holeCardsBySeat,
  });
  const act = (handNumber: number, street: string, seat: number, action: string, boardCards: string[] = []) => ({
    type: 'action', handNumber, street, seat, action, boardCards,
  });
  const flop = ['Ah', 'Kd', '9s'];
  const turn = [...flop, 'Qc'];
  const river = [...turn, '3h'];
  const usage = { inputTokens: 100, cacheReadTokens: 40, cacheWriteTokens: 0, outputTokens: 20, reasoningTokens: 5 };
  return [
    { type: 'run_start', seats: [1, 2, 3].map((seat) => ({ seat, label: `p${seat}` })) },
    // Hand 1: p1 opens, p2 3-bets, p3 folds (facing a 3-bet: no 3-bet opportunity), p1 calls; p2 c-bets, p1 floats then bluffs the turn; p2 wins.
    start(1, { 1: ['7c', '2d'], 2: ['As', 'Ac'], 3: ['8h', '4s'] }),
    act(1, 'preflop', 1, 'raise'),
    act(1, 'preflop', 2, 'raise'),
    act(1, 'preflop', 3, 'fold'),
    act(1, 'preflop', 1, 'call'),
    { type: 'street_deal', street: 'flop' },
    act(1, 'flop', 2, 'bet', flop),
    act(1, 'flop', 1, 'call', flop),
    act(1, 'turn', 2, 'check', turn),
    act(1, 'turn', 1, 'bet', turn),
    act(1, 'turn', 2, 'call', turn),
    act(1, 'river', 2, 'check', river),
    act(1, 'river', 1, 'check', river),
    { type: 'hand_end', winners: [2], payoffsBySeat: { 1: -78, 2: 80, 3: -2 }, allInEvPayoffsBySeat: { 1: -78, 2: 80, 3: -2 } },
    { type: 'decision', seat: 1, illegalActionRetries: 1, fallbackReason: null, contextTrimmed: null,
      steps: [{ toolCalls: [{ toolName: 'bash' }, { toolName: 'submit_action' }], usage }] },
    { type: 'decision', seat: 1, illegalActionRetries: 0, fallbackReason: 'infra_error', contextTrimmed: { trimmedThroughHand: 1 }, steps: [] },
    // Hand 2: p2 folds, p3 limps, p1 checks; checked down; p1 wins.
    start(2, { 1: ['Kh', 'Ks'], 2: ['5c', '6c'], 3: ['4c', '5d'] }),
    act(2, 'preflop', 2, 'fold'),
    act(2, 'preflop', 3, 'call'),
    act(2, 'preflop', 1, 'check'),
    { type: 'street_deal', street: 'flop' },
    act(2, 'flop', 3, 'check', flop),
    act(2, 'flop', 1, 'check', flop),
    { type: 'hand_end', winners: [1], payoffsBySeat: { 1: 2, 2: 0, 3: -2 }, allInEvPayoffsBySeat: { 1: 2, 2: 0, 3: -2 } },
  ];
}

describe('analytics', () => {
  it('computes hand-verified stats per player', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'poker-analytics-'));
    await writeFile(join(dir, 'events.jsonl'), events().map((e) => JSON.stringify(e)).join('\n'));
    const [p1, p2, p3] = await analyzeRuns([dir]);

    expect(p1).toMatchObject({
      label: 'p1', hands: 2, netChips: -76, bb100: -1900, allInEvBb100: -1900, vpip: 50, pfr: 50, af: 1, afq: 50,
      threeBet: null, cbet: null, wtsd: 100, wsd: 50, riverBluff: null, postflopBluff: 100,
      bashCallsPerHand: 0.5, illegalActions: 1, infraFallbacks: 1, contextTrims: 1,
      tokens: { input: 100, cacheRead: 40, output: 20, reasoning: 5 },
    });
    expect(p2).toMatchObject({
      label: 'p2', netChips: 80, bb100: 2000, vpip: 50, pfr: 50, af: 1, threeBet: 100, cbet: 100,
      wtsd: 100, wsd: 100, postflopBluff: 0,
    });
    expect(p3).toMatchObject({ label: 'p3', netChips: -4, vpip: 50, pfr: 0, threeBet: null, wtsd: 100, wsd: 0, af: null });

    const table = formatStatsTable([p1, p2, p3]);
    expect(table.split('\n')).toHaveLength(7);
    expect(table).toContain('| p2 ');
  });
});
