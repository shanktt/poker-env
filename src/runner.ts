import { appendFile, mkdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { seatContext, type RunConfig } from './config.ts';
import { PokerKitSidecar } from './engine/pokerkit-sidecar.ts';
import { SeatView } from './engine/formatting.ts';
import { Table } from './engine/table.ts';
import type { RunEvent, SeatInfo } from './events.ts';
import { Agent } from './harness/agent.ts';
import { resolveModel } from './harness/providers.ts';
import { LocalDirSandbox } from './harness/sandbox.ts';

export interface RunResult {
  runId: string;
  runDir: string;
  handsPlayed: number;
}

export interface RunOptions {
  onEvent?: (event: RunEvent) => void;
}

const timestamp = () => new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);

/** Play one match: `config.hands` hands (or until fewer than two seats have chips). */
export async function runMatch(config: RunConfig, { onEvent }: RunOptions = {}): Promise<RunResult> {
  const started = performance.now();
  const runId = config.runId ?? `${timestamp()}-seed${config.seed}`;
  const runDir = resolve(config.outputDir, runId);
  await mkdir(runDir, { recursive: true });
  const emit = async (event: RunEvent) => {
    await appendFile(join(runDir, 'events.jsonl'), `${JSON.stringify(event)}\n`);
    onEvent?.(event);
  };

  const seats = await Promise.all(
    config.seats.map(async (seatConfig, i) => {
      const seat = i + 1;
      const info: SeatInfo = {
        seat,
        displayName: config.anonymizeSeats ? `Seat ${seat}` : seatConfig.name,
        label: seatConfig.name,
        provider: seatConfig.provider,
        model: seatConfig.model,
        reasoningEffort: seatConfig.reasoningEffort ?? null,
        enableBash: seatConfig.enableBash,
        context: seatContext(config, seatConfig),
      };
      const backend = await new LocalDirSandbox(join(runDir, 'seats', `seat_${seat}`)).init();
      await backend.writeFile('history.log', '');
      await backend.writeFile('history.jsonl', '');
      const agent = new Agent({
        ...config.agent,
        displayName: info.displayName,
        anonymizeSeats: config.anonymizeSeats,
        backend,
        enableBash: info.enableBash,
        context: info.context,
        logRawPayloads: config.logRawPayloads,
        resolveModel: (current) =>
          resolveModel(seatConfig, { promptCacheKey: `${runId}-seat${seat}`, mockSeed: config.seed * 100 + seat, current }),
      });
      return { info, backend, agent };
    }),
  );
  const names = Object.fromEntries(seats.map((s) => [s.info.seat, s.info.displayName]));

  await emit({ type: 'run_start', runId, startedAt: new Date().toISOString(), config, seats: seats.map((s) => s.info) });

  const engine = new PokerKitSidecar();
  const table = new Table(
    { seed: config.seed, ...config.table },
    engine,
    seats.map(({ info, backend, agent }) => ({ seat: info.seat, decider: agent, view: new SeatView(info.seat, names, backend) })),
    emit,
  );

  let handsPlayed = 0;
  try {
    while (handsPlayed < config.hands && table.activeSeats().length >= 2) {
      await table.playHand(++handsPlayed);
    }
  } finally {
    await engine.close();
    await Promise.all(seats.map((s) => s.backend.close()));
  }

  await emit({
    type: 'run_end',
    completedAt: new Date().toISOString(),
    handsPlayed,
    totalDurationMs: Math.round(performance.now() - started),
  });
  return { runId, runDir, handsPlayed };
}

/**
 * With `rotateSeats`, replay the identical seeded decks once per rotation so every player sits in
 * every seat (cancelling card luck). Otherwise a single match.
 */
export async function runSuite(config: RunConfig, options: RunOptions = {}): Promise<RunResult[]> {
  if (!config.rotateSeats) return [await runMatch(config, options)];
  const baseId = config.runId ?? `${timestamp()}-seed${config.seed}`;
  const results: RunResult[] = [];
  for (let r = 0; r < config.seats.length; r++) {
    const seats = [...config.seats.slice(r), ...config.seats.slice(0, r)];
    results.push(await runMatch({ ...config, seats, runId: `${baseId}-rot${r}` }, options));
  }
  return results;
}
