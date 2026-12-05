import { generateText, isStepCount, tool } from 'ai';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { loadConfig } from '../src/config.ts';
import { resolveModel } from '../src/harness/providers.ts';
import type { TurnState } from '../src/harness/tools.ts';

const REASONING_DETAILS = [{ type: 'reasoning.text', text: 'AKo on the button: raise.', format: 'unknown', index: 0 }];

/** Step 1 calls a tool with reasoning; step 2 answers in text. Both report cached prompt tokens. */
const RESPONSES = [
  {
    message: {
      role: 'assistant',
      content: '',
      reasoning: 'AKo on the button: raise.',
      reasoning_details: REASONING_DETAILS,
      tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'act', arguments: '{"action":"raise","amount":6}' } }],
    },
    finish_reason: 'tool_calls',
  },
  { message: { role: 'assistant', content: 'Raised to 6.' }, finish_reason: 'stop' },
].map(({ message, finish_reason }, i) => ({
  id: `gen-${i}`,
  object: 'chat.completion',
  created: 0,
  model: 'deepseek/deepseek-v4.1-flash-1017',
  provider: 'DeepInfra',
  choices: [{ index: 0, message, finish_reason }],
  usage: { prompt_tokens: 1000, completion_tokens: 50, total_tokens: 1050, prompt_tokens_details: { cached_tokens: 800 * i } },
}));

describe('openrouter provider', () => {
  const bodies: any[] = [];

  beforeEach(() => {
    bodies.length = 0;
    vi.stubEnv('OPENROUTER_API_KEY', 'test-key');
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init: RequestInit) => {
        bodies.push(JSON.parse(init.body as string));
        return Response.json(RESPONSES[bodies.length - 1]);
      }),
    );
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it('sends provider pinning, reasoning effort and session id, and replays reasoning across steps', async () => {
    const config = await loadConfig('configs/deepseek_v41_4max.yaml');
    const seat = config.seats[0]!;
    const { model, providerOptions } = resolveModel(seat, { promptCacheKey: 'run-seat1', mockSeed: 0, current: () => ({}) as TurnState });

    const result = await generateText({
      model,
      providerOptions,
      prompt: 'Your turn.',
      tools: { act: tool({ inputSchema: z.object({ action: z.string(), amount: z.number() }), execute: async () => 'ok' }) },
      stopWhen: isStepCount(2),
    });

    const [first, second] = bodies;
    expect(vi.mocked(fetch).mock.calls[0]![0]).toBe('https://openrouter.ai/api/v1/chat/completions');
    expect(first).toMatchObject({
      model: 'deepseek/deepseek-v4.1-flash-1017',
      provider: { order: seat.openrouterProvider!.order, ignore: seat.openrouterProvider!.ignore },
      reasoning: { effort: 'low' },
      session_id: 'run-seat1',
    });
    expect(first.provider.order[0]).toBe('deepinfra/fp8');
    expect(first.provider.ignore).toContain('sail-research/fp4/us');

    // The assistant tool-call turn is replayed with its reasoning on the next step.
    const assistant = second.messages.find((m: any) => m.role === 'assistant');
    expect(assistant).toMatchObject({
      reasoning: 'AKo on the button: raise.',
      reasoning_details: REASONING_DETAILS,
      tool_calls: [{ id: 'call_1', function: { name: 'act' } }],
    });
    expect(second.messages.at(-1)).toMatchObject({ role: 'tool', tool_call_id: 'call_1' });

    expect(result.steps[0]!.reasoningText).toBe('AKo on the button: raise.');
    expect(result.steps[0]!.toolCalls[0]!.input).toEqual({ action: 'raise', amount: 6 });
    expect(result.steps[1]!.usage.inputTokenDetails.cacheReadTokens).toBe(800);
    expect(result.text).toBe('Raised to 6.');
  });
});
