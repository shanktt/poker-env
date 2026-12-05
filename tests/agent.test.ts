import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MockLanguageModelV4 } from 'ai/test';
import { describe, expect, it } from 'vitest';
import type { Turn } from '../src/engine/table.ts';
import type { ActionRequest, LegalActions } from '../src/engine/types.ts';
import { Agent } from '../src/harness/agent.ts';
import { LocalDirSandbox } from '../src/harness/sandbox.ts';

const LEGAL: LegalActions = {
  canFold: true,
  canCheck: false,
  callAmount: 2,
  canBetOrRaise: true,
  minRaiseTo: 4,
  maxRaiseTo: 200,
  currentBet: 2,
  pot: 3,
  sidePots: [],
};

function fakeTurn(handNumber: number, submitted: ActionRequest[] = []): Turn {
  return {
    handNumber,
    street: 'preflop',
    seat: 1,
    positions: { 1: 'BTN/SB', 2: 'BB' },
    holeCards: ['As', 'Kd'],
    boardCards: [],
    pot: 3,
    stacks: { 1: 199, 2: 198 },
    bets: { 1: 1, 2: 2 },
    foldedSeats: [],
    allInSeats: [],
    legalActions: LEGAL,
    prompt: `Hand ${handNumber}: your turn. ${'x'.repeat(200)}`,
    submit: async (req) => {
      if (req.action === 'check') return 'Illegal action: check is not legal here. Legal actions: fold | call 2 | raise';
      submitted.push(req);
      return null;
    },
  };
}

let n = 0;
function step(toolName: string, input: object, inputTokens = 100, outputTokens = 10) {
  return {
    content: [
      { type: 'reasoning' as const, text: 'hmm' },
      { type: 'tool-call' as const, toolCallId: `c${++n}`, toolName, input: JSON.stringify(input) },
    ],
    finishReason: { unified: 'tool-calls' as const, raw: undefined },
    usage: {
      inputTokens: { total: inputTokens, noCache: inputTokens, cacheRead: 7, cacheWrite: 0 },
      outputTokens: { total: outputTokens, text: outputTokens, reasoning: 3 },
    },
    warnings: [],
  };
}

async function makeAgent(doGenerate: ConstructorParameters<typeof MockLanguageModelV4>[0] extends infer O ? O extends { doGenerate?: infer G } ? G : never : never, overrides = {}) {
  const backend = await new LocalDirSandbox(await mkdtemp(join(tmpdir(), 'poker-agent-'))).init();
  return new Agent({
    displayName: 'Seat 1',
    resolveModel: () => ({ model: new MockLanguageModelV4({ doGenerate }) }),
    backend,
    enableBash: true,
    context: { highWatermarkTokens: 60_000, lowWatermarkTokens: 20_000 },
    maxSteps: 8,
    maxIllegalActionRetries: 2,
    maxInfraRetries: 2,
    bashTimeoutMs: 5000,
    logRawPayloads: false,
    retryBaseDelayMs: 1,
    ...overrides,
  });
}

describe('Agent turn loop', () => {
  it('lets the model correct an illegal action within the same turn', async () => {
    const submitted: ActionRequest[] = [];
    const agent = await makeAgent([step('submit_action', { action: 'check' }), step('submit_action', { action: 'call' })]);
    const d = await agent.decide(fakeTurn(1, submitted));
    expect(d).toMatchObject({ illegalActionRetries: 1, fallbackReason: null, error: null });
    expect(submitted).toEqual([{ action: 'call' }]);
    expect(d.steps).toHaveLength(2);
    expect(d.steps[0].toolCalls[0].result).toMatch(/Illegal action.*\n.*2 attempt\(s\) left/);
    expect(d.steps[0].usage).toEqual({ inputTokens: 100, cacheReadTokens: 7, cacheWriteTokens: 0, outputTokens: 10, reasoningTokens: 3 });
    expect(d.steps[0].reasoningText).toBe('hmm');
  });

  it('stops after maxIllegalActionRetries and tags illegal_action', async () => {
    const agent = await makeAgent(Array.from({ length: 6 }, () => step('submit_action', { action: 'check' })));
    const d = await agent.decide(fakeTurn(1));
    expect(d.steps).toHaveLength(3); // 1 attempt + 2 retries
    expect(d).toMatchObject({ illegalActionRetries: 3, fallbackReason: 'illegal_action' });
    expect(d.steps[2].toolCalls[0].result).toContain('No attempts left');
  });

  it('runs bash tools and tags max_steps when the model never submits', async () => {
    const agent = await makeAgent(Array.from({ length: 3 }, () => step('bash', { command: 'echo hi' })), { maxSteps: 3 });
    const d = await agent.decide(fakeTurn(1));
    expect(d.steps).toHaveLength(3);
    expect(d.steps[0].toolCalls[0]).toMatchObject({ toolName: 'bash', args: { command: 'echo hi' }, result: 'exit_code: 0\nstdout:\nhi\n' });
    expect(d.fallbackReason).toBe('max_steps');
  });

  it('retries infra errors with backoff, then tags infra_error', async () => {
    let calls = 0;
    const agent = await makeAgent(async () => {
      calls++;
      throw new Error('503 overloaded');
    });
    const d = await agent.decide(fakeTurn(1));
    expect(calls).toBe(3); // 1 + maxInfraRetries
    expect(d).toMatchObject({ fallbackReason: 'infra_error', error: '503 overloaded', steps: [] });
  });

  it('tracks context from the FINAL step usage, not the cumulative sum', async () => {
    const agent = await makeAgent([
      step('bash', { command: 'true' }, 1000, 10),
      step('submit_action', { action: 'call' }, 5000, 20),
      step('submit_action', { action: 'call' }),
    ]);
    await agent.decide(fakeTurn(1));
    const turn2 = fakeTurn(2);
    const d = await agent.decide(turn2);
    const promptTokens = Math.ceil(JSON.stringify([{ role: 'user', content: turn2.prompt }]).length / 4);
    expect(d.contextTokensBefore).toBe(5020 + promptTokens);
  });

  it('reactively trims old hands on a context-length error and succeeds', async () => {
    let call = 0;
    const agent = await makeAgent(async () => {
      call++;
      if (call === 3) throw new Error('prompt is too long: maximum context length exceeded');
      return step('submit_action', { action: 'call' });
    });
    await agent.decide(fakeTurn(1));
    await agent.decide(fakeTurn(2));
    const d = await agent.decide(fakeTurn(3));
    expect(d.fallbackReason).toBeNull();
    expect(d.contextTrimmed).toMatchObject({ trimmedThroughHand: 2 });
    expect(agent.messages()[0].content).toContain('Hands 1–2');
  });

  it('trims proactively at the high watermark on a hand boundary', async () => {
    const agent = await makeAgent(async () => step('submit_action', { action: 'call' }, 900, 50), {
      context: { highWatermarkTokens: 900, lowWatermarkTokens: 200 },
    });
    await agent.decide(fakeTurn(1));
    const turn2 = fakeTurn(2);
    const d = await agent.decide(turn2);
    const promptTokens = Math.ceil(JSON.stringify([{ role: 'user', content: turn2.prompt }]).length / 4);
    // last call's final step (900 + 50) + the new delta tips it over; hand 1 is dropped, hand 2 kept whole
    expect(d.contextTrimmed).toMatchObject({ trimmedThroughHand: 1, tokensBefore: 950 + promptTokens });
    expect(d.contextTokensBefore).toBe(d.contextTrimmed!.tokensAfter);
    const messages = agent.messages();
    expect(messages[1]).toMatchObject({ role: 'user', content: expect.stringContaining('Hand 2') });
  });
});
