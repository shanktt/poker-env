/** One agent per seat: a persistent conversation driven by AI SDK generateText with tools. */
import { generateText, isStepCount, type ModelMessage } from 'ai';
import type { ContextConfig } from '../config.ts';
import type { ContextTrim, FallbackReason, StepRecord } from '../events.ts';
import type { AgentDecision, Decider, Turn } from '../engine/table.ts';
import { SlidingWindowContext } from './context.ts';
import type { ResolvedModel } from './providers.ts';
import type { BashBackend } from './sandbox.ts';
import { createTools, turnFinished, type TurnState } from './tools.ts';

export interface AgentOptions {
  displayName: string;
  anonymizeSeats?: boolean;
  resolveModel: (current: () => TurnState) => ResolvedModel;
  backend: BashBackend;
  enableBash: boolean;
  context: ContextConfig;
  maxSteps: number;
  maxIllegalActionRetries: number;
  maxInfraRetries: number;
  bashTimeoutMs: number;
  logRawPayloads: boolean;
  retryBaseDelayMs?: number;
}

export function buildInstructions(displayName: string, enableBash: boolean, anonymizeSeats = true): string {
  return [
    `You are ${displayName}, a player in a No-Limit Texas Hold'em cash game against other AI agents.`,
    'Your objective is to maximize your expected chip winnings (EV) over many hands. Every chip counts the same; there are no prizes for survival.',
    '',
    'Rules: standard NLHE. Blinds (and any ante) are posted automatically. Stacks may be topped up between hands per the table rebuy policy.',
    anonymizeSeats
      ? 'Seats are anonymous; other players may adapt to you just as you can adapt to them.'
      : 'Other players may adapt to you just as you can adapt to them.',
    '',
    'Each user message contains everything public that happened since your last turn (actions, board cards, showdowns and results of previous hands),',
    'followed by your current decision: position, hole cards, board, stacks, pot and the exact legal actions.',
    '',
    'Tools:',
    '- submit_action(action, amount?): action is one of fold | check | call | bet | raise | all_in. For bet/raise, amount is the TOTAL',
    '  you are putting in this street ("raise to"), within the legal min/max shown. An illegal action is rejected with the legal options; fix it and resubmit.',
    ...(enableBash
      ? [
          '- bash(command): runs in your private workspace. history.log is the readable history of everything you have seen; history.jsonl is the',
          '  same as structured JSON lines; scratch/ persists between turns for your own notes, opponent models or scripts. Use it whenever it helps.',
        ]
      : []),
    '',
    'You must finish every turn by calling submit_action exactly once with a legal action.',
  ].join('\n');
}

const CONTEXT_ERROR = /context[_ ]length|context window|too long|maximum context|max_tokens|token limit/i;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export class Agent implements Decider {
  private context: SlidingWindowContext;
  private state!: TurnState;
  private tools;
  private resolved: ResolvedModel;
  private instructions: string;

  constructor(private options: AgentOptions) {
    const current = () => this.state;
    this.instructions = buildInstructions(options.displayName, options.enableBash, options.anonymizeSeats ?? true);
    this.tools = createTools({ ...options, current });
    this.resolved = options.resolveModel(current);
    this.context = new SlidingWindowContext(options.context, this.instructions.length + 2000);
  }

  /** The conversation as it would be sent next (exposed for tests and inspection). */
  messages(): ModelMessage[] {
    return this.context.messages();
  }

  async decide(turn: Turn): Promise<AgentDecision> {
    const start = performance.now();
    this.context.append(turn.handNumber, [{ role: 'user', content: turn.prompt }]);
    let contextTrimmed = this.context.maybeTrim();
    const contextTokensBefore = this.context.estimate();
    this.state = { turn, accepted: false, illegalAttempts: 0, toolDurations: new Map() };

    let steps: StepRecord[] = [];
    let fallbackReason: FallbackReason | null = null;
    let error: string | null = null;
    try {
      const { result, durations, trim } = await this.generate();
      contextTrimmed = trim ?? contextTrimmed;
      this.context.append(turn.handNumber, result.response.messages);
      const last = result.steps.at(-1)!;
      this.context.recordUsage((last.usage.inputTokens ?? 0) + (last.usage.outputTokens ?? 0));
      steps = result.steps.map((step, i) => this.stepRecord(step, durations[i]));
      if (!this.state.accepted) {
        fallbackReason = this.state.illegalAttempts > this.options.maxIllegalActionRetries ? 'illegal_action' : 'max_steps';
      }
    } catch (e) {
      fallbackReason = 'infra_error';
      error = e instanceof Error ? e.message : String(e);
    }

    return {
      contextTokensBefore,
      contextTrimmed,
      steps,
      illegalActionRetries: this.state.illegalAttempts,
      fallbackReason,
      error,
      totalDurationMs: Math.round(performance.now() - start),
    };
  }

  /** Model call with exponential-backoff infra retries and a reactive trim on context-length errors. */
  private async generate() {
    const { maxSteps, maxIllegalActionRetries, maxInfraRetries, retryBaseDelayMs = 1000 } = this.options;
    let trim: ContextTrim | null = null;
    for (let attempt = 0; ; attempt++) {
      const durations: number[] = [];
      let stepStart = performance.now();
      try {
        const result = await generateText({
          model: this.resolved.model,
          providerOptions: this.resolved.providerOptions,
          instructions: this.instructions,
          messages: this.context.messages(),
          tools: this.tools,
          maxRetries: 0,
          stopWhen: [isStepCount(maxSteps), () => turnFinished(this.state, maxIllegalActionRetries)],
          onStepEnd: () => {
            durations.push(Math.round(performance.now() - stepStart));
            stepStart = performance.now();
          },
        });
        return { result, durations, trim };
      } catch (e) {
        if (!trim && e instanceof Error && CONTEXT_ERROR.test(e.message)) {
          trim = this.context.maybeTrim(true);
          if (trim) continue;
        }
        if (attempt >= maxInfraRetries) throw e;
        await sleep(retryBaseDelayMs * 2 ** attempt);
      }
    }
  }

  private stepRecord(step: Awaited<ReturnType<typeof this.generate>>['result']['steps'][number], durationMs: number): StepRecord {
    const { usage } = step;
    return {
      stepNumber: step.stepNumber,
      reasoningText: step.reasoningText ?? null,
      text: step.text,
      toolCalls: step.toolCalls.map((call) => ({
        toolName: call.toolName,
        args: call.input,
        result: step.toolResults.find((r) => r.toolCallId === call.toolCallId)?.output,
        durationMs: this.state.toolDurations.get(call.toolCallId) ?? 0,
      })),
      usage: {
        inputTokens: usage.inputTokens ?? 0,
        cacheReadTokens: usage.inputTokenDetails.cacheReadTokens ?? 0,
        cacheWriteTokens: usage.inputTokenDetails.cacheWriteTokens ?? 0,
        outputTokens: usage.outputTokens ?? 0,
        reasoningTokens: usage.outputTokenDetails.reasoningTokens ?? 0,
      },
      durationMs,
      ...(this.options.logRawPayloads && { rawRequest: step.request.body, rawResponse: step.response.body }),
    };
  }
}
