import type { Card } from './types.ts';

const RANKS = '23456789TJQKA';
const SUITS = 'cdhs';

/** mulberry32: tiny deterministic PRNG returning floats in [0, 1). */
export function seededRng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Per-hand deck seed derived from the run seed, so seat rotations replay identical decks. */
export const deckSeed = (runSeed: number, handNumber: number) => (Math.imul(runSeed, 0x9e3779b1) + handNumber) >>> 0;

export function shuffledDeck(seed: number): Card[] {
  const deck = [...RANKS].flatMap((r) => [...SUITS].map((s) => r + s));
  const rng = seededRng(seed);
  for (let i = deck.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [deck[i], deck[j]] = [deck[j], deck[i]];
  }
  return deck;
}

export const rankValue = (card: Card) => RANKS.indexOf(card[0]) + 2;

export enum HandCategory {
  HighCard,
  Pair,
  TwoPair,
  Trips,
  Straight,
  Flush,
  FullHouse,
  Quads,
  StraightFlush,
}

function hasStraight(values: number[]): boolean {
  const set = new Set(values);
  if (set.has(14)) set.add(1);
  return [...set].some((v) => [1, 2, 3, 4].every((d) => set.has(v + d)));
}

/** Made-hand category of the best 5-card hand among the given cards (any count >= 1). */
export function handCategory(cards: Card[]): HandCategory {
  const bySuit = Object.groupBy(cards, (c) => c[1]);
  const flushCards = Object.values(bySuit).find((cs) => cs!.length >= 5);
  if (flushCards && hasStraight(flushCards.map(rankValue))) return HandCategory.StraightFlush;

  const counts = Object.values(Object.groupBy(cards, (c) => c[0])).map((cs) => cs!.length).sort((a, b) => b - a);
  if (counts[0] === 4) return HandCategory.Quads;
  if (counts[0] === 3 && counts[1] >= 2) return HandCategory.FullHouse;
  if (flushCards) return HandCategory.Flush;
  if (hasStraight(cards.map(rankValue))) return HandCategory.Straight;
  if (counts[0] === 3) return HandCategory.Trips;
  if (counts[0] === 2 && counts[1] === 2) return HandCategory.TwoPair;
  if (counts[0] === 2) return HandCategory.Pair;
  return HandCategory.HighCard;
}

/** True when the hole cards add nothing to the board's made hand (a showdown-weak holding). */
export function isWeakHand(hole: Card[], board: Card[]): boolean {
  const category = handCategory([...hole, ...board]);
  return category === HandCategory.HighCard || category === handCategory(board);
}

/** Crude 0..1 preflop strength: pairs, high cards, suitedness, connectedness. */
export function preflopStrength([a, b]: Card[]): number {
  const [hi, lo] = [rankValue(a), rankValue(b)].sort((x, y) => y - x);
  if (hi === lo) return Math.min(1, 0.5 + hi / 28);
  const score = (hi + lo) / 28 + (a[1] === b[1] ? 0.06 : 0) - Math.min(hi - lo - 1, 4) * 0.03;
  return Math.max(0, Math.min(1, score - 0.15));
}
