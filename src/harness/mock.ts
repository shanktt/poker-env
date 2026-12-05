/**
 * Zero-cost mock policies exposed as a real AI SDK language model, so mock seats exercise the exact
 * same harness path (generateText, tools, context window, pruning) as frontier models.
 */
import { MockLanguageModelV4 } from 'ai/test';
import { HandCategory, handCategory, isWeakHand, preflopStrength, seededRng } from '../engine/cards.ts';
import type { ActionRequest, LegalActions } from '../engine/types.ts';
import type { Turn } from '../engine/table.ts';
import type { MOCK_POLICIES } from '../config.ts';
import type { TurnState } from './tools.ts';

export type MockPolicy = (typeof MOCK_POLICIES)[number];
type Rng = () => number;

/** 0..1 hand strength from ground-truth cards the seat can see. */
function strength(turn: Turn): number {
  if (!turn.boardCards.length) return preflopStrength(turn.holeCards);
  if (isWeakHand(turn.holeCards, turn.boardCards)) return 0.15;
  const category = handCategory([...turn.holeCards, ...turn.boardCards]);
  return category >= HandCategory.TwoPair ? 0.85 : 0.55;
}

const passive = (l: LegalActions): ActionRequest => (l.canCheck ? { action: 'check' } : { action: 'fold' });
const call = (l: LegalActions): ActionRequest => (l.canCheck ? { action: 'check' } : { action: 'call' });

function raise(l: LegalActions, potFraction: number): ActionRequest {
  if (!l.canBetOrRaise) return call(l);
  const target = Math.round(l.currentBet + l.callAmount + l.pot * potFraction);
  const amount = Math.min(l.maxRaiseTo!, Math.max(l.minRaiseTo!, target));
  return { action: l.currentBet > 0 ? 'raise' : 'bet', amount };
}

const POLICIES: Record<Exclude<MockPolicy, 'bash_inspector'>, (t: Turn, rng: Rng) => ActionRequest> = {
  random(t, rng) {
    const l = t.legalActions;
    if (l.callAmount > 0 && rng() < 0.1) return { action: 'check' }; // deliberately illegal: exercises retries
    const r = rng();
    if (r < 0.25) return passive(l);
    if (r < 0.7) return call(l);
    return raise(l, rng());
  },
  tight(t, rng) {
    const l = t.legalActions;
    const s = strength(t);
    if (s > 0.8) return raise(l, 0.75);
    if (s > 0.5 && l.callAmount <= l.pot / 2) return rng() < 0.3 ? raise(l, 0.5) : call(l);
    return passive(l);
  },
  aggressive(t, rng) {
    const l = t.legalActions;
    const s = strength(t);
    if (s > 0.45 || rng() < 0.35) return raise(l, 0.6 + rng());
    return rng() < 0.5 ? call(l) : passive(l);
  },
  calling_station(t, rng) {
    const l = t.legalActions;
    return strength(t) > 0.8 && rng() < 0.3 ? raise(l, 0.5) : call(l);
  },
};

interface ToolResultSoFar {
  toolName: string;
}

export function createMockModel(policy: MockPolicy, seed: number, current: () => TurnState) {
  const rng = seededRng(seed);
  let callCounter = 0;

  return new MockLanguageModelV4({
    provider: 'mock',
    modelId: policy,
    doGenerate: async ({ prompt }) => {
      const { turn } = current();
      const thisTurn = prompt.slice(prompt.findLastIndex((m) => m.role === 'user') + 1);
      const results: ToolResultSoFar[] = thisTurn.flatMap((m) =>
        m.role === 'tool' ? m.content.filter((p) => p.type === 'tool-result') : [],
      );

      let toolName = 'submit_action';
      let input: object;
      let thought: string;
      if (policy === 'bash_inspector' && !results.some((r) => r.toolName === 'bash')) {
        toolName = 'bash';
        input = {
          command:
            `tail -n 8 history.log; wc -l < history.jsonl; ` +
            `echo "hand ${turn.handNumber} ${turn.street}: ${turn.holeCards.join(' ')}" >> scratch/notes.txt; ls scratch`,
        };
        thought = 'Let me review my hand history and record a note before acting.';
      } else if (results.some((r) => r.toolName === 'submit_action')) {
        input = call(turn.legalActions);
        thought = 'My previous action was rejected; I will take a safe legal action.';
      } else {
        input = POLICIES[policy === 'bash_inspector' ? 'tight' : policy](turn, rng);
        thought = `Policy ${policy}: hand strength ${strength(turn).toFixed(2)}.`;
      }

      const inputTokens = Math.ceil(JSON.stringify(prompt).length / 4);
      const outputTokens = Math.ceil((thought.length + JSON.stringify(input).length) / 4);
      return {
        content: [
          { type: 'reasoning', text: thought },
          { type: 'tool-call', toolCallId: `mock_${seed}_${++callCounter}`, toolName, input: JSON.stringify(input) },
        ],
        finishReason: { unified: 'tool-calls', raw: undefined },
        usage: {
          inputTokens: { total: inputTokens, noCache: inputTokens, cacheRead: 0, cacheWrite: 0 },
          outputTokens: { total: outputTokens, text: outputTokens, reasoning: Math.ceil(thought.length / 4) },
        },
        warnings: [],
      };
    },
  });
}
