import { readFile } from 'node:fs/promises';
import { parse } from 'yaml';
import { z } from 'zod';

export const MOCK_POLICIES = ['random', 'tight', 'aggressive', 'calling_station', 'bash_inspector'] as const;

const ContextConfig = z.object({
  highWatermarkTokens: z.number().int().positive(),
  lowWatermarkTokens: z.number().int().positive(),
});

export const SeatConfig = z.object({
  name: z.string(),
  provider: z.enum(['openai', 'anthropic', 'google', 'xai', 'openrouter', 'mock']),
  /** Provider model id; for `mock`, the policy name. */
  model: z.string(),
  reasoningEffort: z.string().optional(),
  /** OpenRouter provider routing (https://openrouter.ai/docs/guides/routing/provider-selection). */
  openrouterProvider: z
    .object({
      order: z.array(z.string()).optional(),
      only: z.array(z.string()).optional(),
      ignore: z.array(z.string()).optional(),
      allowFallbacks: z.boolean().optional(),
    })
    .optional(),
  enableBash: z.boolean().default(true),
  context: ContextConfig.partial().optional(),
});

export const RunConfig = z
  .object({
    runId: z.string().optional(),
    outputDir: z.string().default('runs'),
    seed: z.number().int().default(1),
    hands: z.number().int().positive(),
    table: z.object({
      smallBlind: z.number().int().positive(),
      bigBlind: z.number().int().positive(),
      ante: z.number().int().nonnegative().default(0),
      startingStack: z.number().int().positive(),
      rebuyMode: z.enum(['auto_topup', 'auto_rebuy_on_bust', 'no_rebuy']).default('auto_topup'),
    }),
    anonymizeSeats: z.boolean().default(true),
    rotateSeats: z.boolean().default(false),
    logRawPayloads: z.boolean().default(false),
    context: ContextConfig.default({ highWatermarkTokens: 60_000, lowWatermarkTokens: 20_000 }),
    agent: z
      .object({
        maxSteps: z.number().int().positive().default(12),
        maxIllegalActionRetries: z.number().int().nonnegative().default(2),
        maxInfraRetries: z.number().int().nonnegative().default(3),
        bashTimeoutMs: z.number().int().positive().default(10_000),
      })
      .prefault({}),
    seats: z.array(SeatConfig).min(2).max(9),
  })
  .superRefine((config, ctx) => {
    config.seats.forEach((seat, i) => {
      if (seat.provider === 'mock' && !(MOCK_POLICIES as readonly string[]).includes(seat.model)) {
        ctx.addIssue({ code: 'custom', path: ['seats', i, 'model'], message: `mock model must be one of ${MOCK_POLICIES}` });
      }
    });
  });

export type SeatConfig = z.infer<typeof SeatConfig>;
export type RunConfig = z.infer<typeof RunConfig>;
export type ContextConfig = z.infer<typeof ContextConfig>;

export const seatContext = (config: RunConfig, seat: SeatConfig): ContextConfig => ({ ...config.context, ...seat.context });

export async function loadConfig(path: string): Promise<RunConfig> {
  return RunConfig.parse(parse(await readFile(path, 'utf8')));
}
