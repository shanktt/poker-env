import type { ModelMessage, ToolCallPart, ToolResultPart } from 'ai';
import { describe, expect, it } from 'vitest';
import { SlidingWindowContext, trimNotice } from '../src/harness/context.ts';

/** One decision turn: user delta, assistant (reasoning + tool call with provider metadata), tool result. */
function turn(hand: number, i: number, padding = 400): ModelMessage[] {
  const toolCallId = `call_${hand}_${i}`;
  return [
    { role: 'user', content: `Hand ${hand} turn ${i} ${'x'.repeat(padding)}` },
    {
      role: 'assistant',
      content: [
        { type: 'reasoning', text: `thinking about hand ${hand}`, providerOptions: { anthropic: { signature: 'sig' } } },
        {
          type: 'tool-call',
          toolCallId,
          toolName: 'submit_action',
          input: { action: 'call' },
          providerOptions: { google: { thoughtSignature: `ts_${hand}_${i}` } },
        },
      ],
    },
    { role: 'tool', content: [{ type: 'tool-result', toolCallId, toolName: 'submit_action', output: { type: 'text', value: 'Accepted' } }] },
  ];
}

function filled(config = { highWatermarkTokens: 2000, lowWatermarkTokens: 1000 }) {
  const ctx = new SlidingWindowContext(config);
  for (let hand = 1; hand <= 10; hand++) for (let i = 0; i < 2; i++) ctx.append(hand, turn(hand, i));
  return ctx;
}

type Part = Exclude<ModelMessage['content'], string>[number];
const partsOf = (messages: ModelMessage[]): Part[] => messages.flatMap((m) => (typeof m.content === 'string' ? [] : [...m.content]));

describe('SlidingWindowContext', () => {
  it('does not trim (or prune reasoning) below the high watermark', () => {
    const ctx = filled({ highWatermarkTokens: 100_000, lowWatermarkTokens: 50_000 });
    const before = ctx.messages();
    expect(ctx.maybeTrim()).toBeNull();
    expect(ctx.messages()).toEqual(before);
    expect(partsOf(before).filter((p) => p.type === 'reasoning')).toHaveLength(20);
  });

  it('uses the last call baseline plus a chars/4 estimate for newly appended content', () => {
    const ctx = new SlidingWindowContext({ highWatermarkTokens: 10_000, lowWatermarkTokens: 5000 });
    ctx.append(1, turn(1, 0));
    ctx.recordUsage(1234);
    expect(ctx.estimate()).toBe(1234);
    const delta: ModelMessage[] = [{ role: 'user', content: 'y'.repeat(400) }];
    ctx.append(2, delta);
    expect(ctx.estimate()).toBe(1234 + Math.ceil(JSON.stringify(delta).length / 4));
  });

  it('drops oldest whole hands down to the low watermark, prunes reasoning, keeps tool-call metadata', () => {
    const ctx = filled();
    ctx.recordUsage(2500); // final-step usage above the high watermark
    const trim = ctx.maybeTrim()!;
    expect(trim).not.toBeNull();
    expect(trim.tokensBefore).toBe(2500);
    expect(trim.tokensAfter).toBeLessThanOrEqual(1000);

    const messages = ctx.messages();
    expect(messages[0]).toEqual({ role: 'user', content: trimNotice(trim.trimmedThroughHand) });
    expect(messages[0].content).toContain(`Hands 1–${trim.trimmedThroughHand}`);
    // History restarts exactly at the first turn of hand trimmedThroughHand + 1.
    expect(messages[1]).toMatchObject({ role: 'user', content: expect.stringContaining(`Hand ${trim.trimmedThroughHand + 1} turn 0`) });
    expect(messages.at(-3)).toMatchObject({ role: 'user', content: expect.stringContaining('Hand 10 turn 1') });

    const parts = partsOf(messages);
    expect(parts.some((p) => p.type === 'reasoning')).toBe(false);
    const calls = parts.filter((p): p is ToolCallPart => p.type === 'tool-call');
    const results = parts.filter((p): p is ToolResultPart => p.type === 'tool-result');
    expect(calls.length).toBeGreaterThan(0);
    expect(calls.map((c) => c.toolCallId)).toEqual(results.map((r) => r.toolCallId)); // no orphaned pairs
    for (const call of calls) expect(call.providerOptions?.google?.thoughtSignature).toMatch(/^ts_/);
  });

  it('always keeps the newest hand, even if it alone exceeds the low watermark', () => {
    const ctx = new SlidingWindowContext({ highWatermarkTokens: 500, lowWatermarkTokens: 100 });
    ctx.append(1, turn(1, 0, 2000));
    ctx.append(2, turn(2, 0, 2000));
    ctx.append(2, turn(2, 1, 2000));
    const trim = ctx.maybeTrim()!;
    expect(trim.trimmedThroughHand).toBe(1);
    const users = ctx.messages().filter((m) => m.role === 'user');
    expect(users).toHaveLength(3); // notice + both turns of hand 2 (never sliced mid-hand)
  });

  it('a forced trim (reactive context-length fallback) works below the watermark', () => {
    const ctx = filled({ highWatermarkTokens: 1_000_000, lowWatermarkTokens: 1000 });
    expect(ctx.maybeTrim()).toBeNull();
    expect(ctx.maybeTrim(true)).not.toBeNull();
  });
});
