import type { Replay } from "./replay";
import type { NameMode } from "./types";

export interface SeatDisplay {
  name: string;
  /** Model identifier; null in anonymous mode. */
  model: string | null;
  /** Provider accent colour; neutral in anonymous mode so it doesn't leak identity. */
  accent: string;
}

const PROVIDER_ACCENT: Array<[RegExp, string]> = [
  [/openai|gpt|\bo\d\b/i, "#6fa79a"],
  [/anthropic|claude/i, "#c48a6a"],
  [/google|gemini|vertex/i, "#7f9bd1"],
  [/xai|grok/i, "#a7a9b3"],
  [/deepseek/i, "#8c86c9"],
  [/mistral/i, "#c9a865"],
  [/meta|llama/i, "#6f95b8"],
  [/qwen|alibaba/i, "#a487b8"],
];

const FALLBACK = ["#7fa38f", "#a08fb8", "#b89a7f", "#7f9fb8", "#b87f8f", "#8fb8a8"];

export function providerAccent(provider: string, model: string): string {
  const key = `${provider} ${model}`;
  for (const [re, c] of PROVIDER_ACCENT) if (re.test(provider || model)) return c;
  let h = 0;
  for (const ch of key) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return FALLBACK[h % FALLBACK.length];
}

export function seatDisplay(replay: Replay | null, seat: number, mode: NameMode): SeatDisplay {
  const cfg = replay?.seats[seat];
  const anonName = cfg?.displayName || `Seat ${seat + 1}`;
  if (mode === "anon" || !cfg) return { name: anonName, model: null, accent: "#5b6270" };
  const model = [cfg.provider, cfg.model].filter(Boolean).join("/") + (cfg.reasoningEffort ? ` · ${cfg.reasoningEffort}` : "");
  return {
    name: cfg.label || cfg.model || anonName,
    model: model || null,
    accent: providerAccent(cfg.provider, cfg.model),
  };
}
