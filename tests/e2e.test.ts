import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { analyzeRuns, readEvents, type PlayerStats } from '../src/analytics.ts';
import { loadConfig, RunConfig } from '../src/config.ts';
import type { HandEndEvent, HandStartEvent, RunEvent } from '../src/events.ts';
import { runMatch, runSuite, type RunResult } from '../src/runner.ts';

let result: RunResult;
let events: RunEvent[];
let stats: Map<string, PlayerStats>;
const ofType = <T extends RunEvent['type']>(type: T) => events.filter((e) => e.type === type) as Extract<RunEvent, { type: T }>[];

beforeAll(async () => {
  const config = await loadConfig('configs/example_mock_6max.yaml');
  const outputDir = await mkdtemp(join(tmpdir(), 'poker-e2e-'));
  result = await runMatch({ ...config, outputDir, runId: 'e2e' });
  events = await readEvents(result.runDir);
  stats = new Map((await analyzeRuns([result.runDir])).map((s) => [s.label, s]));
}, 120_000);

describe('30-hand 6-max mock match', () => {
  it('writes a complete, replayable event stream', () => {
    expect(result.handsPlayed).toBe(30);
    expect(events[0].type).toBe('run_start');
    expect(events.at(-1)).toMatchObject({ type: 'run_end', handsPlayed: 30 });
    expect(ofType('hand_start')).toHaveLength(30);
    expect(ofType('hand_end')).toHaveLength(30);
    expect(ofType('hand_start').map((h) => h.buttonSeat)).toEqual(Array.from({ length: 30 }, (_, i) => (i % 6) + 1));
    // Every action is preceded by the decision that produced it.
    events.forEach((e, i) => {
      if (e.type === 'action') expect(events[i - 1]).toMatchObject({ type: 'decision', seat: e.seat, handNumber: e.handNumber });
    });
  });

  it('conserves chips every hand', () => {
    const starts = new Map(ofType('hand_start').map((h) => [h.handNumber, h]));
    for (const end of ofType('hand_end')) {
      const payoffs = Object.values(end.payoffsBySeat);
      expect(payoffs.reduce((a, b) => a + b, 0)).toBe(0);
      expect(Object.values(end.allInEvPayoffsBySeat).reduce((a, b) => a + b, 0)).toBeCloseTo(0, 0);
      const start = starts.get(end.handNumber)!;
      for (const [seat, stack] of Object.entries(end.endingStacks)) {
        expect(stack).toBe(start.startingStacks[+seat] + end.payoffsBySeat[+seat]);
      }
    }
  });

  it('bash_inspector really runs bash against its own workspace', async () => {
    const decisions = ofType('decision').filter((d) => d.seat === 5);
    const bashCalls = decisions.flatMap((d) => d.steps.flatMap((s) => s.toolCalls)).filter((t) => t.toolName === 'bash');
    expect(bashCalls.length).toBe(decisions.length);
    expect(bashCalls.at(-1)!.result).toMatch(/^exit_code: 0\nstdout:\n[\s\S]*notes\.txt/);
    const notes = await readFile(join(result.runDir, 'seats/seat_5/scratch/notes.txt'), 'utf8');
    expect(notes.trim().split('\n')).toHaveLength(decisions.length);
  });

  it("censors each seat's history to what it legally saw", async () => {
    const ends = new Map(ofType('hand_end').map((h) => [h.handNumber, h]));
    for (let seat = 1; seat <= 6; seat++) {
      const dir = join(result.runDir, `seats/seat_${seat}`);
      const jsonl = await readFile(join(dir, 'history.jsonl'), 'utf8');
      expect(jsonl).not.toMatch(/holeCardsBySeat|deckSeed|phh|allInEv/);
      const log = await readFile(join(dir, 'history.log'), 'utf8');
      const blocks = log.split('*** HAND #').slice(1);
      expect(blocks).toHaveLength(30);
      for (const start of ofType('hand_start')) {
        const block = blocks[start.handNumber - 1];
        const end = ends.get(start.handNumber)!;
        for (const [other, cards] of Object.entries(start.holeCardsBySeat)) {
          const visible = +other === seat || end.shownCardsBySeat[+other] !== undefined;
          expect(block.includes(`[${cards.join(' ')}]`)).toBe(visible);
        }
      }
    }
  });

  it('exercises illegal-action retries and context trims without fallbacks', () => {
    const decisions = ofType('decision');
    expect(decisions.filter((d) => d.illegalActionRetries > 0).every((d) => d.seat === 1)).toBe(true);
    expect(decisions.some((d) => d.illegalActionRetries > 0)).toBe(true);
    expect(decisions.every((d) => d.fallbackReason === null)).toBe(true);
    expect(decisions.some((d) => d.contextTrimmed !== null)).toBe(true);
  });

  it('produces accurate analytics', () => {
    expect(stats.size).toBe(6);
    const all = [...stats.values()];
    expect(all.every((s) => s.hands === 30)).toBe(true);
    expect(all.reduce((a, s) => a + s.netChips, 0)).toBe(0);
    for (const s of all) expect(s.vpip).toBeGreaterThanOrEqual(s.pfr);
    expect(stats.get('mock-bash-inspector')!.bashCallsPerHand).toBeGreaterThan(0);
    expect(all.filter((s) => s.bashCallsPerHand > 0).map((s) => s.label)).toEqual(['mock-bash-inspector']);
    expect(stats.get('mock-random')!.illegalActions).toBeGreaterThan(0);

    // Recompute VPIP and net independently from raw events for one player.
    const seat = 4;
    const vpipHands = new Set(
      ofType('action').filter((a) => a.seat === seat && a.street === 'preflop' && ['call', 'bet', 'raise'].includes(a.action)).map((a) => a.handNumber),
    );
    const station = stats.get('mock-station')!;
    expect(station.vpip).toBeCloseTo((100 * vpipHands.size) / 30);
    expect(station.netChips).toBe(ofType('hand_end').reduce((a, h: HandEndEvent) => a + h.payoffsBySeat[seat], 0));
  });
});

describe('seat-rotation suite', () => {
  it('replays identical decks with players rotated through seats', async () => {
    const config = RunConfig.parse({
      outputDir: await mkdtemp(join(tmpdir(), 'poker-suite-')),
      runId: 'suite',
      seed: 3,
      hands: 5,
      rotateSeats: true,
      table: { smallBlind: 1, bigBlind: 2, startingStack: 100 },
      seats: [
        { name: 'a', provider: 'mock', model: 'tight', enableBash: false },
        { name: 'b', provider: 'mock', model: 'aggressive', enableBash: false },
      ],
    });
    const runs = await runSuite(config);
    expect(runs.map((r) => r.runId)).toEqual(['suite-rot0', 'suite-rot1']);
    const [r0, r1] = await Promise.all(runs.map((r) => readEvents(r.runDir)));
    const starts = (es: RunEvent[]) => es.filter((e): e is HandStartEvent => e.type === 'hand_start');
    expect(starts(r0).map((h) => h.holeCardsBySeat)).toEqual(starts(r1).map((h) => h.holeCardsBySeat));
    const labels = (es: RunEvent[]) => (es[0] as Extract<RunEvent, { type: 'run_start' }>).seats.map((s) => s.label);
    expect(labels(r0)).toEqual(['a', 'b']);
    expect(labels(r1)).toEqual(['b', 'a']);
    const stats = await analyzeRuns(runs.map((r) => r.runDir));
    expect(stats.map((s) => s.hands)).toEqual([10, 10]);
  }, 60_000);
});
