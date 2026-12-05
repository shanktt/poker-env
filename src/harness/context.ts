/**
 * Token-based sliding-window context, trimmed only on hand boundaries.
 *
 * Active tokens = final step's (input + output) usage from the last model call, plus a chars/4
 * estimate for anything appended since. Normal turns are append-only (prompt caches stay warm);
 * only a trim rewrites history, and then old reasoning is pruned so providers never see dangling
 * thinking/`rs_*` items after front-truncation.
 */
import { pruneMessages, type ModelMessage } from 'ai';
import type { ContextConfig } from '../config.ts';
import type { ContextTrim } from '../events.ts';

interface HandSegment {
  handNumber: number;
  messages: ModelMessage[];
}

const estimateTokens = (chars: number) => Math.ceil(chars / 4);
const charsOf = (messages: ModelMessage[]) => JSON.stringify(messages).length;

export const trimNotice = (throughHand: number) =>
  `Earlier context (Hands 1–${throughHand}) was trimmed to stay within your context budget. Full visible hand ` +
  'history remains on disk in history.log and history.jsonl, and your notes remain in scratch/.';

export class SlidingWindowContext {
  private hands: HandSegment[] = [];
  private trimmedThroughHand = 0;
  private baselineTokens = 0;
  private charsSinceBaseline = 0;

  /** `overheadChars` approximates instructions + tool schemas, which count against the window too. */
  constructor(
    private config: ContextConfig,
    private overheadChars = 0,
  ) {}

  messages(): ModelMessage[] {
    const history = this.hands.flatMap((h) => h.messages);
    return this.trimmedThroughHand ? [{ role: 'user', content: trimNotice(this.trimmedThroughHand) }, ...history] : history;
  }

  append(handNumber: number, messages: ModelMessage[]): void {
    const last = this.hands.at(-1);
    if (last?.handNumber === handNumber) last.messages.push(...messages);
    else this.hands.push({ handNumber, messages: [...messages] });
    this.charsSinceBaseline += charsOf(messages);
  }

  /** Call after each model call with the FINAL step's inputTokens + outputTokens. */
  recordUsage(finalStepTokens: number): void {
    this.baselineTokens = finalStepTokens;
    this.charsSinceBaseline = 0;
  }

  estimate(): number {
    return this.baselineTokens + estimateTokens(this.charsSinceBaseline);
  }

  /**
   * At or above the high watermark, drop the oldest complete hands until the rest fits under the low
   * watermark, always keeping the newest hand. `force` (after a provider context-length error, i.e.
   * our estimate was wrong) keeps only the newest hand.
   */
  maybeTrim(force = false): ContextTrim | null {
    const tokensBefore = this.estimate();
    if (!force && tokensBefore < this.config.highWatermarkTokens) return null;

    let kept = this.hands;
    const keptTokens = () => estimateTokens(this.overheadChars + charsOf(kept.flatMap((h) => h.messages)));
    while (kept.length > 1 && (force || keptTokens() > this.config.lowWatermarkTokens)) kept = kept.slice(1);
    if (kept.length === this.hands.length) return null;

    this.trimmedThroughHand = kept[0].handNumber - 1;
    this.hands = kept.map((h) => ({
      handNumber: h.handNumber,
      messages: pruneMessages({ messages: h.messages, reasoning: 'all', emptyMessages: 'remove' }),
    }));
    this.baselineTokens = 0;
    this.charsSinceBaseline = this.overheadChars + charsOf(this.messages());
    return { trimmedThroughHand: this.trimmedThroughHand, tokensBefore, tokensAfter: this.estimate() };
  }
}
