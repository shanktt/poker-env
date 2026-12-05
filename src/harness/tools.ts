/** Tool registry: `bash` (optional, per seat) and `submit_action` (validated live against the engine). */
import { tool, type ToolSet } from 'ai';
import { z } from 'zod';
import type { Turn } from '../engine/table.ts';
import type { BashBackend } from './sandbox.ts';

/** Mutable per-turn state shared by the tools and the agent loop. */
export interface TurnState {
  turn: Turn;
  accepted: boolean;
  illegalAttempts: number;
  toolDurations: Map<string, number>;
}

export interface ToolOptions {
  backend: BashBackend;
  enableBash: boolean;
  bashTimeoutMs: number;
  maxIllegalActionRetries: number;
  current: () => TurnState;
}

export const turnFinished = (state: TurnState, maxIllegalActionRetries: number) =>
  state.accepted || state.illegalAttempts > maxIllegalActionRetries;

function timed<I, O>(current: () => TurnState, fn: (input: I) => Promise<O>) {
  return async (input: I, { toolCallId }: { toolCallId: string }) => {
    const start = performance.now();
    const output = await fn(input);
    current().toolDurations.set(toolCallId, Math.round(performance.now() - start));
    return output;
  };
}

export function createTools({ backend, enableBash, bashTimeoutMs, maxIllegalActionRetries, current }: ToolOptions): ToolSet {
  const submit_action = tool({
    description:
      'Submit your poker action for the current decision. For bet/raise, `amount` is the TOTAL you are betting/raising to ' +
      'this street (not the increment). all_in commits your whole stack. Ends your turn when accepted.',
    inputSchema: z.object({
      action: z.enum(['fold', 'check', 'call', 'bet', 'raise', 'all_in']),
      amount: z.number().int().positive().optional().describe('Required for bet/raise: total amount to bet/raise to.'),
    }),
    execute: timed(current, async ({ action, amount }) => {
      const state = current();
      const error = await state.turn.submit({ action, amount });
      if (error === null) {
        state.accepted = true;
        return `Accepted: ${action}${amount === undefined ? '' : ` ${amount}`}.`;
      }
      state.illegalAttempts++;
      const left = maxIllegalActionRetries - state.illegalAttempts + 1;
      return left > 0
        ? `${error}\nCall submit_action again with a legal action (${left} attempt(s) left).`
        : `${error}\nNo attempts left: you will check if possible, otherwise fold.`;
    }),
  });

  if (!enableBash) return { submit_action };

  const bash = tool({
    description:
      'Run a bash command in your private workspace (cwd). It contains history.log (readable hand history of ' +
      'everything you have seen), history.jsonl (the same as structured JSON lines) and scratch/ (persistent notes/scripts).',
    inputSchema: z.object({ command: z.string().describe('The bash command to run.') }),
    execute: timed(current, async ({ command }) => {
      const r = await backend.exec(command, bashTimeoutMs);
      return [
        `exit_code: ${r.timedOut ? `timeout after ${bashTimeoutMs}ms` : r.exitCode}`,
        r.stdout && `stdout:\n${r.stdout}`,
        r.stderr && `stderr:\n${r.stderr}`,
      ]
        .filter(Boolean)
        .join('\n');
    }),
  });

  return { bash, submit_action };
}
