import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import type { ActionRequest, ApplyResult, LegalActions, PokerEngine, Snapshot, StartHandParams } from './types.ts';

const ENGINE_DIR = fileURLToPath(new URL('../../engine/', import.meta.url));

type Response =
  | { id: number; ok: true; result: unknown }
  | { id: number; ok: false; error: { type: 'illegal_action' | 'engine_error'; message: string; legal_actions?: unknown } };

const toCamel = (key: string) => key.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase());
const toSnake = (key: string) => key.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);

function mapKeys(value: unknown, fn: (key: string) => string): any {
  if (Array.isArray(value)) return value.map((v) => mapKeys(v, fn));
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [fn(k), mapKeys(v, fn)]));
  }
  return value;
}

/** PokerKit NLHE over a long-lived stdio JSON-lines Python process (see engine/poker_sidecar.py). */
export class PokerKitSidecar implements PokerEngine {
  private proc: ChildProcessWithoutNullStreams;
  private pending = new Map<number, (r: Response) => void>();
  private nextId = 1;

  constructor(python = `${ENGINE_DIR}.venv/bin/python`) {
    this.proc = spawn(python, [`${ENGINE_DIR}poker_sidecar.py`], { stdio: 'pipe' });
    this.proc.stderr.on('data', (d) => process.stderr.write(`[sidecar] ${d}`));
    createInterface({ input: this.proc.stdout }).on('line', (line) => {
      const res = JSON.parse(line) as Response;
      this.pending.get(res.id)?.(res);
      this.pending.delete(res.id);
    });
  }

  private call(cmd: string, params: object): Promise<Response> {
    const id = this.nextId++;
    this.proc.stdin.write(`${JSON.stringify({ id, cmd, ...mapKeys(params, toSnake) })}\n`);
    return new Promise((resolve) => this.pending.set(id, resolve));
  }

  async startHand(params: StartHandParams): Promise<Snapshot> {
    const res = await this.call('start_hand', params);
    if (!res.ok) throw new Error(`start_hand failed: ${res.error.message}`);
    return mapKeys(res.result, toCamel);
  }

  async applyAction(request: ActionRequest): Promise<ApplyResult> {
    const res = await this.call('apply_action', request);
    if (res.ok) return { ok: true, snapshot: mapKeys(res.result, toCamel) };
    if (res.error.type === 'engine_error') throw new Error(`apply_action failed: ${res.error.message}`);
    return { ok: false, error: res.error.message, legalActions: mapKeys(res.error.legal_actions, toCamel) as LegalActions };
  }

  async close(): Promise<void> {
    this.proc.stdin.end();
    await new Promise((resolve) => this.proc.once('exit', resolve));
  }
}
