/** Direct provider packages (plus OpenRouter chat completions with provider pinning) with reasoning + prompt-caching options, plus the $0 mock provider. */
import { anthropic, type AnthropicLanguageModelOptions } from '@ai-sdk/anthropic';
import { google, type GoogleLanguageModelOptions } from '@ai-sdk/google';
import { openai, type OpenAILanguageModelResponsesOptions } from '@ai-sdk/openai';
import { openrouter, type OpenRouterProviderOptions } from '@openrouter/ai-sdk-provider';
import { xai, type XaiLanguageModelResponsesOptions } from '@ai-sdk/xai';
import type { generateText, LanguageModel } from 'ai';
import type { SeatConfig } from '../config.ts';
import { createMockModel, type MockPolicy } from './mock.ts';
import type { TurnState } from './tools.ts';

export type ProviderOptions = NonNullable<Parameters<typeof generateText>[0]['providerOptions']>;

export interface ResolvedModel {
  model: LanguageModel;
  providerOptions?: ProviderOptions;
}

export interface ResolveContext {
  /** Stable per-seat key so providers route repeated prefixes to the same cache. */
  promptCacheKey: string;
  mockSeed: number;
  current: () => TurnState;
}

export function resolveModel(seat: SeatConfig, ctx: ResolveContext): ResolvedModel {
  const effort = seat.reasoningEffort;
  switch (seat.provider) {
    case 'openai':
      return {
        model: openai.responses(seat.model),
        providerOptions: {
          openai: {
            store: false,
            reasoningSummary: 'detailed',
            promptCacheKey: ctx.promptCacheKey,
            ...(effort && { reasoningEffort: effort }),
          } satisfies OpenAILanguageModelResponsesOptions,
        },
      };
    case 'anthropic':
      return {
        model: anthropic(seat.model),
        providerOptions: {
          anthropic: {
            thinking: { type: 'adaptive', display: 'summarized' },
            cacheControl: { type: 'ephemeral' },
            ...(effort && { effort: effort as AnthropicLanguageModelOptions['effort'] }),
          } satisfies AnthropicLanguageModelOptions,
        },
      };
    case 'google':
      return {
        model: google(seat.model),
        providerOptions: {
          google: {
            thinkingConfig: {
              includeThoughts: true,
              ...(effort && { thinkingLevel: effort as 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' }),
            },
          } satisfies GoogleLanguageModelOptions,
        },
      };
    case 'xai':
      return {
        model: xai.responses(seat.model),
        providerOptions: {
          xai: {
            store: false,
            promptCacheKey: ctx.promptCacheKey,
            ...(effort && { reasoningEffort: effort as XaiLanguageModelResponsesOptions['reasoningEffort'] }),
          } satisfies XaiLanguageModelResponsesOptions,
        },
      };
    case 'openrouter': {
      const routing = seat.openrouterProvider;
      return {
        // Chat completions: the provider replays `reasoning_details` on assistant turns across steps.
        model: openrouter.chat(seat.model, {
          ...(routing && {
            provider: { order: routing.order, only: routing.only, ignore: routing.ignore, allow_fallbacks: routing.allowFallbacks },
          }),
          ...(effort && { reasoning: { effort: effort as Extract<OpenRouterProviderOptions['reasoning'], { effort: unknown }>['effort'] } }),
          // OpenRouter's sticky-routing / session key (supersedes the OpenAI-style `prompt_cache_key`).
          extraBody: { session_id: ctx.promptCacheKey },
        }),
      };
    }
    case 'mock':
      return { model: createMockModel(seat.model as MockPolicy, ctx.mockSeed, ctx.current) };
  }
}
