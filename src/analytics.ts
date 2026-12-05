/** Aggregate one or more run directories' events.jsonl into per-player (label) stats. */
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { isWeakHand } from './engine/cards.ts';
import type { Card } from './engine/types.ts';
import type { RunEvent } from './events.ts';

export interface PlayerStats {
  label: string;
  hands: number;
  netChips: number;
  bb100: number;
  allInEvBb100: number;
  vpip: number;
  pfr: number;
  af: number | null;
  afq: number | null;
  threeBet: number | null;
  cbet: number | null;
  wtsd: number | null;
  wsd: number | null;
  riverBluff: number | null;
  postflopBluff: number | null;
  bashCallsPerHand: number;
  illegalActions: number;
  infraFallbacks: number;
  contextTrims: number;
  tokens: { input: number; cacheRead: number; output: number; reasoning: number };
}

class Counter {
  hands = 0;
  net = 0;
  netBb = 0;
  evNetBb = 0;
  vpip = 0;
  pfr = 0;
  postflopAgg = 0;
  postflopCalls = 0;
  postflopFolds = 0;
  threeBetOpp = 0;
  threeBet = 0;
  cbetOpp = 0;
  cbet = 0;
  sawFlop = 0;
  wtsd = 0;
  wsd = 0;
  riverBets = 0;
  riverBluffs = 0;
  postflopBets = 0;
  postflopBluffs = 0;
  bashCalls = 0;
  illegal = 0;
  infra = 0;
  trims = 0;
  tokens = { input: 0, cacheRead: 0, output: 0, reasoning: 0 };
}

interface HandState {
  bb: number;
  holeCards: Record<number, Card[]>;
  vpip: Set<number>;
  pfr: Set<number>;
  folded: Set<number>;
  sawFlop: number[];
  preflopRaises: number;
  lastPreflopRaiser: number | null;
  flopBet: boolean;
}

const pct = (num: number, den: number) => (den ? (100 * num) / den : null);

export async function readEvents(runDir: string): Promise<RunEvent[]> {
  const text = await readFile(join(runDir, 'events.jsonl'), 'utf8');
  return text.trim().split('\n').map((line) => JSON.parse(line));
}

export async function analyzeRuns(runDirs: string[]): Promise<PlayerStats[]> {
  const counters = new Map<string, Counter>();
  for (const dir of runDirs) {
    let labels: Record<number, string> = {};
    let hand!: HandState;
    const c = (seat: number) => {
      const label = labels[seat];
      if (!counters.has(label)) counters.set(label, new Counter());
      return counters.get(label)!;
    };

    for (const e of await readEvents(dir)) {
      switch (e.type) {
        case 'run_start':
          labels = Object.fromEntries(e.seats.map((s) => [s.seat, s.label]));
          break;
        case 'hand_start':
          hand = {
            bb: e.bigBlind,
            holeCards: e.holeCardsBySeat,
            vpip: new Set(),
            pfr: new Set(),
            folded: new Set(),
            sawFlop: [],
            preflopRaises: 0,
            lastPreflopRaiser: null,
            flopBet: false,
          };
          for (const seat of Object.keys(e.startingStacks)) c(+seat).hands++;
          break;
        case 'street_deal':
          if (e.street === 'flop') {
            hand.sawFlop = Object.keys(hand.holeCards).map(Number).filter((s) => !hand.folded.has(s));
          }
          break;
        case 'action': {
          const stats = c(e.seat);
          const aggressive = e.action === 'bet' || e.action === 'raise';
          if (e.action === 'fold') hand.folded.add(e.seat);
          if (e.street === 'preflop') {
            if (hand.preflopRaises === 1) stats.threeBetOpp++;
            if (hand.preflopRaises === 1 && aggressive) stats.threeBet++;
            if (e.action !== 'fold' && e.action !== 'check') hand.vpip.add(e.seat);
            if (aggressive) {
              hand.pfr.add(e.seat);
              hand.preflopRaises++;
              hand.lastPreflopRaiser = e.seat;
            }
            break;
          }
          if (e.street === 'flop' && !hand.flopBet && e.seat === hand.lastPreflopRaiser) {
            stats.cbetOpp++;
            if (aggressive) stats.cbet++;
          }
          if (e.street === 'flop' && aggressive) hand.flopBet = true;
          if (aggressive) {
            stats.postflopAgg++;
            const weak = isWeakHand(hand.holeCards[e.seat], e.boardCards);
            stats.postflopBets++;
            stats.postflopBluffs += +weak;
            if (e.street === 'river') {
              stats.riverBets++;
              stats.riverBluffs += +weak;
            }
          }
          if (e.action === 'call') stats.postflopCalls++;
          if (e.action === 'fold') stats.postflopFolds++;
          break;
        }
        case 'hand_end': {
          for (const seat of hand.vpip) c(seat).vpip++;
          for (const seat of hand.pfr) c(seat).pfr++;
          const unfolded = Object.keys(hand.holeCards).map(Number).filter((s) => !hand.folded.has(s));
          const showdown = unfolded.length >= 2;
          for (const seat of hand.sawFlop) {
            const stats = c(seat);
            stats.sawFlop++;
            if (showdown && !hand.folded.has(seat)) {
              stats.wtsd++;
              if (e.winners.includes(seat)) stats.wsd++;
            }
          }
          for (const [seat, payoff] of Object.entries(e.payoffsBySeat)) {
            const stats = c(+seat);
            stats.net += payoff;
            stats.netBb += payoff / hand.bb;
            stats.evNetBb += e.allInEvPayoffsBySeat[+seat] / hand.bb;
          }
          break;
        }
        case 'decision': {
          const stats = c(e.seat);
          stats.illegal += e.illegalActionRetries;
          stats.infra += +(e.fallbackReason === 'infra_error');
          stats.trims += +(e.contextTrimmed !== null);
          for (const step of e.steps) {
            stats.bashCalls += step.toolCalls.filter((t) => t.toolName === 'bash').length;
            stats.tokens.input += step.usage.inputTokens;
            stats.tokens.cacheRead += step.usage.cacheReadTokens;
            stats.tokens.output += step.usage.outputTokens;
            stats.tokens.reasoning += step.usage.reasoningTokens;
          }
          break;
        }
      }
    }
  }

  return [...counters].map(([label, s]) => ({
    label,
    hands: s.hands,
    netChips: s.net,
    bb100: (100 * s.netBb) / s.hands,
    allInEvBb100: (100 * s.evNetBb) / s.hands,
    vpip: pct(s.vpip, s.hands)!,
    pfr: pct(s.pfr, s.hands)!,
    af: s.postflopCalls ? s.postflopAgg / s.postflopCalls : null,
    afq: pct(s.postflopAgg, s.postflopAgg + s.postflopCalls + s.postflopFolds),
    threeBet: pct(s.threeBet, s.threeBetOpp),
    cbet: pct(s.cbet, s.cbetOpp),
    wtsd: pct(s.wtsd, s.sawFlop),
    wsd: pct(s.wsd, s.wtsd),
    riverBluff: pct(s.riverBluffs, s.riverBets),
    postflopBluff: pct(s.postflopBluffs, s.postflopBets),
    bashCallsPerHand: s.bashCalls / s.hands,
    illegalActions: s.illegal,
    infraFallbacks: s.infra,
    contextTrims: s.trims,
    tokens: s.tokens,
  }));
}

const COLUMNS: [string, (s: PlayerStats) => string][] = [
  ['Player', (s) => s.label],
  ['Hands', (s) => `${s.hands}`],
  ['Net', (s) => `${s.netChips}`],
  ['bb/100', (s) => s.bb100.toFixed(1)],
  ['EV bb/100', (s) => s.allInEvBb100.toFixed(1)],
  ['VPIP%', (s) => s.vpip.toFixed(0)],
  ['PFR%', (s) => s.pfr.toFixed(0)],
  ['AF', (s) => s.af?.toFixed(2) ?? '-'],
  ['AFq%', (s) => s.afq?.toFixed(0) ?? '-'],
  ['3Bet%', (s) => s.threeBet?.toFixed(0) ?? '-'],
  ['CBet%', (s) => s.cbet?.toFixed(0) ?? '-'],
  ['WTSD%', (s) => s.wtsd?.toFixed(0) ?? '-'],
  ['W$SD%', (s) => s.wsd?.toFixed(0) ?? '-'],
  ['RivBluff%', (s) => s.riverBluff?.toFixed(0) ?? '-'],
  ['PostBluff%', (s) => s.postflopBluff?.toFixed(0) ?? '-'],
  ['Bash/H', (s) => s.bashCallsPerHand.toFixed(2)],
  ['Illegal', (s) => `${s.illegalActions}`],
  ['Infra', (s) => `${s.infraFallbacks}`],
  ['Trims', (s) => `${s.contextTrims}`],
  ['Tok in/cache/out/reas', (s) => `${s.tokens.input}/${s.tokens.cacheRead}/${s.tokens.output}/${s.tokens.reasoning}`],
];

export function formatStatsTable(stats: PlayerStats[]): string {
  const rows = [COLUMNS.map(([h]) => h), ...stats.map((s) => COLUMNS.map(([, f]) => f(s)))];
  const widths = COLUMNS.map((_, i) => Math.max(...rows.map((r) => r[i].length)));
  const line = (r: string[]) => `| ${r.map((cell, i) => (i ? cell.padStart(widths[i]) : cell.padEnd(widths[i]))).join(' | ')} |`;
  const rule = `+${widths.map((w) => '-'.repeat(w + 2)).join('+')}+`;
  return [rule, line(rows[0]), rule, ...rows.slice(1).map(line), rule].join('\n');
}
