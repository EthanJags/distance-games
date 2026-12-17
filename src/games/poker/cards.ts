/**
 * Cards and hand ranking for Texas Hold'em.
 *
 * A card is a number 0-51: `rank = card >> 2` (0 = deuce … 12 = ace) and
 * `suit = card & 3`. Plain numbers keep the state JSON-shaped and make the
 * evaluator a handful of integer operations.
 */

export const RANKS = "23456789TJQKA";
/** Spades and clubs are drawn solid, hearts and diamonds hollow — see the Board. */
export const SUITS = ["♠", "♥", "♦", "♣"] as const;

export function rankOf(card: number): number {
  return card >> 2;
}

export function suitOf(card: number): number {
  return card & 3;
}

export function cardName(card: number): string {
  return `${RANKS[rankOf(card)]}${SUITS[suitOf(card)]}`;
}

export const CATEGORY_NAMES = [
  "High card",
  "Pair",
  "Two pair",
  "Three of a kind",
  "Straight",
  "Flush",
  "Full house",
  "Four of a kind",
  "Straight flush",
] as const;

/**
 * Scores exactly five cards. Higher is better, and equal scores are a true tie.
 *
 * The category sits above bit 20 and the tiebreak ranks below it, four bits
 * each, most significant first — so one integer comparison settles any two
 * hands, kickers included.
 */
function score5(cards: readonly number[]): number {
  const counts = new Array<number>(13).fill(0);
  let suitMask = 0;
  for (const c of cards) {
    counts[rankOf(c)]++;
    suitMask |= 1 << suitOf(c);
  }
  const flush = (suitMask & (suitMask - 1)) === 0;

  // Ranks ordered by how many of each, then by rank: the tiebreak order for
  // every category, since a full house is ranked by its trips before its pair.
  const groups: [number, number][] = [];
  for (let r = 12; r >= 0; r--) if (counts[r] > 0) groups.push([counts[r], r]);
  groups.sort((a, b) => b[0] - a[0] || b[1] - a[1]);

  let straightHigh = -1;
  if (groups.length === 5) {
    const high = groups[0][1];
    const low = groups[4][1];
    if (high - low === 4) straightHigh = high;
    // The wheel: A-2-3-4-5, where the ace plays low and the five is high.
    else if (high === 12 && groups[1][1] === 3) straightHigh = 3;
  }

  let category: number;
  let ranks: number[];
  if (straightHigh >= 0 && flush) {
    category = 8;
    ranks = [straightHigh];
  } else if (groups[0][0] === 4) {
    category = 7;
    ranks = [groups[0][1], groups[1][1]];
  } else if (groups[0][0] === 3 && groups[1][0] === 2) {
    category = 6;
    ranks = [groups[0][1], groups[1][1]];
  } else if (flush) {
    category = 5;
    ranks = groups.map((g) => g[1]);
  } else if (straightHigh >= 0) {
    category = 4;
    ranks = [straightHigh];
  } else if (groups[0][0] === 3) {
    category = 3;
    ranks = groups.map((g) => g[1]);
  } else if (groups[0][0] === 2 && groups[1][0] === 2) {
    category = 2;
    ranks = groups.map((g) => g[1]);
  } else if (groups[0][0] === 2) {
    category = 1;
    ranks = groups.map((g) => g[1]);
  } else {
    category = 0;
    ranks = groups.map((g) => g[1]);
  }

  let tiebreak = 0;
  for (let i = 0; i < 5; i++) tiebreak = (tiebreak << 4) | (ranks[i] ?? 0);
  return category * (1 << 20) + tiebreak;
}

/** The best five-card score from five to seven cards. */
export function bestScore(cards: readonly number[]): number {
  const n = cards.length;
  if (n < 5) throw new Error("Need at least five cards");
  let best = -1;
  const pick = [0, 0, 0, 0, 0];
  // Every way to leave out n-5 cards: at most 21 hands for seven cards.
  for (let a = 0; a < n; a++)
    for (let b = a + 1; b < n; b++)
      for (let c = b + 1; c < n; c++)
        for (let d = c + 1; d < n; d++)
          for (let e = d + 1; e < n; e++) {
            pick[0] = cards[a];
            pick[1] = cards[b];
            pick[2] = cards[c];
            pick[3] = cards[d];
            pick[4] = cards[e];
            const s = score5(pick);
            if (s > best) best = s;
          }
  return best;
}

export function categoryOf(score: number): number {
  return Math.floor(score / (1 << 20));
}

export function describeScore(score: number): string {
  return CATEGORY_NAMES[categoryOf(score)];
}

/**
 * A small fast generator, seeded with 128 bits. Each hand gets its own fresh
 * seed (see the engine), so the 52 outputs of one shuffle say nothing usable
 * about the next deck.
 */
function sfc32(a: number, b: number, c: number, d: number): () => number {
  return () => {
    a >>>= 0;
    b >>>= 0;
    c >>>= 0;
    d >>>= 0;
    const t = (((a + b) | 0) + d) | 0;
    d = (d + 1) | 0;
    a = b ^ (b >>> 9);
    b = (c + (c << 3)) | 0;
    c = (c << 21) | (c >>> 11);
    c = (c + t) | 0;
    return (t >>> 0) / 4294967296;
  };
}

/** A full deck in an order fixed entirely by the four seed words. */
export function shuffledDeck(seed: readonly number[]): number[] {
  const random = sfc32(seed[0], seed[1], seed[2], seed[3]);
  // Warm up: sfc32's first few outputs are correlated with the seed.
  for (let i = 0; i < 12; i++) random();
  const deck = Array.from({ length: 52 }, (_, i) => i);
  for (let i = deck.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [deck[i], deck[j]] = [deck[j], deck[i]];
  }
  return deck;
}
