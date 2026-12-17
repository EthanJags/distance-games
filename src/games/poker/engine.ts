import type { GameDef, GameResult, MoveOutcome, PlayerIndex } from "../types";
import { bestScore, describeScore, shuffledDeck } from "./cards";

/**
 * No-limit Texas Hold'em, played as a freezeout: everyone starts with the same
 * stack, the blinds rise on a fixed schedule, and the game is over when one
 * player has every chip.
 *
 * Two things here differ from every other engine in this folder:
 *
 * - **The shuffle needs real entropy.** A deck derived from anything the
 *   players can see (the seat, the game number) could be recomputed in a
 *   browser console. So `createInitial` draws fresh random seeds once, one per
 *   hand, and every deck after that is a pure function of them. `applyMove`
 *   stays deterministic, which is what the server's retrying transaction needs,
 *   and `view` never lets a seed or the deck out.
 * - **A hand ends without anyone pressing anything.** The next one is dealt in
 *   the same move that settles the last, and the settled hand is kept as
 *   `lastHand` for the table to show. That keeps the platform's rule that
 *   somebody always holds the turn, which is what bots and hot-seat lean on.
 */

export const STARTING_STACK = 1000;
/** Hands at each blind level before the next. */
export const HANDS_PER_LEVEL = 8;
/** Small blind, big blind. Past the end, each level doubles the last. */
const LEVELS: readonly [number, number][] = [
  [10, 20],
  [15, 30],
  [25, 50],
  [50, 100],
  [75, 150],
  [100, 200],
  [150, 300],
  [250, 500],
  [400, 800],
  [600, 1200],
  [1000, 2000],
];
/** Seeds drawn up front. The schedule ends any game long before this runs out. */
const SEEDED_HANDS = 400;

export type Street = "preflop" | "flop" | "turn" | "river";

export type PokerAction =
  | { type: "fold" }
  | { type: "check" }
  | { type: "call" }
  /** Raise (or bet) so this seat's total in front of it this street is `to`. */
  | { type: "raise"; to: number };

export type HandSummary = {
  hand: number;
  board: number[];
  /** Cards turned over at showdown. Empty when everyone else folded. */
  shown: { seat: PlayerIndex; cards: number[]; hand: string }[];
  /** Chips each seat took from the pot. */
  won: { seat: PlayerIndex; amount: number; hand: string | null }[];
};

export type PokerState = {
  /** Four 32-bit words per hand. Never leaves the server. */
  seeds: number[];
  /** The rest of this hand's deck. Never leaves the server. */
  deck: number[];
  players: number;
  stacks: number[];
  /** Hands dealt so far, this one included, from 1. */
  hand: number;
  button: PlayerIndex;
  sb: number;
  bb: number;
  /** Seats dealt into this hand — everyone with chips when it began. */
  dealt: boolean[];
  holes: number[][];
  board: number[];
  street: Street;
  folded: boolean[];
  /** Put in this street. */
  bets: number[];
  /** Put in this hand, all streets — what the side pots are built from. */
  totals: number[];
  /** The bet to match this street. */
  toMatch: number;
  /** The smallest legal raise, as an increment over `toMatch`. */
  minRaise: number;
  /**
   * Acted since the last full raise. A seat that has acted can only call or
   * fold until someone raises in full again — which is what stops a short
   * all-in from reopening the betting.
   */
  acted: boolean[];
  toAct: PlayerIndex | null;
  /** Each seat's last action this street — "Check", "Raise 80" — or null. */
  lastAction: (string | null)[];
  /** Who posted the blinds this hand. */
  sbSeat: PlayerIndex;
  bbSeat: PlayerIndex;
  /** The most recent actions, oldest first, for the table's ticker. */
  log: string[];
  lastHand: HandSummary | null;
  winner: PlayerIndex | null;
};

/** What a seat sees: no seeds, no deck, and nobody else's cards. */
export type PokerView = Omit<PokerState, "seeds" | "deck" | "holes"> & {
  /** Your own cards; every other dealt seat shows `[-1, -1]`. */
  holes: number[][];
  viewer: PlayerIndex;
};

/* ---- setup -------------------------------------------------------------- */

function freshSeeds(): number[] {
  const words = new Uint32Array(SEEDED_HANDS * 4);
  globalThis.crypto.getRandomValues(words);
  return Array.from(words);
}

function seedFor(state: PokerState, hand: number): number[] {
  const i = ((hand - 1) % SEEDED_HANDS) * 4;
  // Only reachable past SEEDED_HANDS hands, which the blind schedule rules
  // out; mixing in the hand number at least keeps decks from repeating.
  const lap = Math.floor((hand - 1) / SEEDED_HANDS);
  return state.seeds.slice(i, i + 4).map((w) => (w ^ Math.imul(lap, 0x9e3779b9)) >>> 0);
}

export function blindsFor(hand: number): [number, number] {
  const level = Math.floor((hand - 1) / HANDS_PER_LEVEL);
  if (level < LEVELS.length) return LEVELS[level] as [number, number];
  const [sb, bb] = LEVELS[LEVELS.length - 1];
  const doublings = level - LEVELS.length + 1;
  return [sb * 2 ** doublings, bb * 2 ** doublings];
}

function nextSeatWith(state: PokerState, from: PlayerIndex, ok: (seat: number) => boolean): PlayerIndex | null {
  for (let step = 1; step <= state.players; step++) {
    const seat = (from + step) % state.players;
    if (ok(seat)) return seat;
  }
  return null;
}

function live(state: PokerState, seat: number): boolean {
  return state.dealt[seat] && !state.folded[seat];
}

/** Still able to bet: in the hand and not all-in. */
function canBet(state: PokerState, seat: number): boolean {
  return live(state, seat) && state.stacks[seat] > 0;
}

function post(state: PokerState, seat: number, amount: number): void {
  const paid = Math.min(amount, state.stacks[seat]);
  state.stacks[seat] -= paid;
  state.bets[seat] += paid;
  state.totals[seat] += paid;
}

/**
 * Deals hand number `hand` with the button on `button`. Mutates `state`,
 * which the callers have already copied.
 */
function dealHand(state: PokerState, hand: number, button: PlayerIndex): void {
  const n = state.players;
  const [sb, bb] = blindsFor(hand);
  state.hand = hand;
  state.button = button;
  state.sb = sb;
  state.bb = bb;
  state.dealt = state.stacks.map((s) => s > 0);
  state.folded = new Array(n).fill(false);
  state.bets = new Array(n).fill(0);
  state.totals = new Array(n).fill(0);
  state.acted = new Array(n).fill(false);
  state.lastAction = new Array(n).fill(null);
  state.board = [];
  state.street = "preflop";

  const deck = shuffledDeck(seedFor(state, hand));
  state.holes = Array.from({ length: n }, () => [] as number[]);
  // Two passes round the table from the button's left, as a dealer would.
  for (let pass = 0; pass < 2; pass++) {
    for (let step = 1; step <= n; step++) {
      const seat = (button + step) % n;
      if (state.dealt[seat]) state.holes[seat].push(deck.pop()!);
    }
  }
  state.deck = deck;

  const inHand = state.dealt.filter(Boolean).length;
  // Heads-up the button is the small blind and acts first before the flop.
  const sbSeat = inHand === 2 ? button : nextSeatWith(state, button, (s) => state.dealt[s])!;
  const bbSeat = nextSeatWith(state, sbSeat, (s) => state.dealt[s])!;
  post(state, sbSeat, sb);
  post(state, bbSeat, bb);
  state.sbSeat = sbSeat;
  state.bbSeat = bbSeat;
  state.toMatch = bb;
  state.minRaise = bb;
  state.log = [
    ...state.log.slice(-6),
    `Hand ${hand} · blinds ${sb}/${bb}`,
  ];

  state.toAct = nextSeatWith(state, bbSeat, (s) => canBet(state, s));
  // Blinds alone can put everyone all-in, or leave one seat with nobody to bet against.
  if (state.toAct === null || roundIsOver(state)) finishRound(state);
}

/* ---- betting ------------------------------------------------------------ */

/** Everyone who can still bet has acted and matched the bet — or nobody is left to bet against. */
function roundIsOver(state: PokerState): boolean {
  const bettors = state.stacks.map((_, s) => s).filter((s) => canBet(state, s));
  const pending = bettors.filter((s) => !state.acted[s] || state.bets[s] < state.toMatch);
  if (pending.length === 0) return true;
  // One seat left with chips, facing no bet it hasn't matched: nothing to decide.
  if (bettors.length === 1 && state.bets[bettors[0]] >= state.toMatch) return true;
  return false;
}

/** Moves to the next street, or settles the hand. */
function finishRound(state: PokerState): void {
  const contenders = state.stacks.map((_, s) => s).filter((s) => live(state, s));
  if (contenders.length === 1) {
    settle(state);
    return;
  }

  const bettors = contenders.filter((s) => state.stacks[s] > 0);
  // Nobody can bet any more: run the rest of the board out and show down.
  const runOut = bettors.length <= 1;

  while (true) {
    if (state.street === "river") {
      settle(state);
      return;
    }
    const deal = state.street === "preflop" ? 3 : 1;
    state.deck.pop(); // burn
    for (let i = 0; i < deal; i++) state.board.push(state.deck.pop()!);
    state.street = state.street === "preflop" ? "flop" : state.street === "flop" ? "turn" : "river";
    state.bets = new Array(state.players).fill(0);
    state.toMatch = 0;
    state.minRaise = state.bb;
    state.acted = new Array(state.players).fill(false);
    // A fold or an all-in still says so; anything else was this street's news.
    state.lastAction = state.lastAction.map((a) => (a === "Fold" || a === "All in" ? a : null));
    if (!runOut) break;
  }

  // After the flop, the first seat left of the button with chips opens.
  state.toAct = nextSeatWith(state, state.button, (s) => canBet(state, s));
}

/**
 * Hands the pot out, side pot by side pot, and deals the next hand — or ends
 * the game when one seat holds everything.
 */
function settle(state: PokerState): void {
  const n = state.players;
  const contenders = state.stacks.map((_, s) => s).filter((s) => live(state, s));
  const showdown = contenders.length > 1;
  const scores = new Array<number>(n).fill(-1);
  if (showdown) {
    for (const s of contenders) scores[s] = bestScore([...state.holes[s], ...state.board]);
  }

  const won = new Array<number>(n).fill(0);
  const remaining = [...state.totals];

  // A bet nobody matched goes back to whoever made it before any pot is built.
  const order = remaining.map((t, s) => [t, s]).sort((a, b) => b[0] - a[0]);
  if (order.length > 1 && order[0][0] > order[1][0]) {
    const [top, seat] = order[0];
    const refund = top - order[1][0];
    remaining[seat] -= refund;
    state.stacks[seat] += refund;
  }

  let lastWinners: number[] = contenders;
  while (remaining.some((r) => r > 0)) {
    const inPot = contenders.filter((s) => remaining[s] > 0);
    if (inPot.length === 0) {
      // Only dead money is left. It goes with the last pot it belonged to.
      const rest = remaining.reduce((a, b) => a + b, 0);
      won[lastWinners[0]] += rest;
      break;
    }
    const level = Math.min(...inPot.map((s) => remaining[s]));
    let pot = 0;
    for (let s = 0; s < n; s++) {
      const take = Math.min(remaining[s], level);
      pot += take;
      remaining[s] -= take;
    }
    const best = Math.max(...inPot.map((s) => scores[s]));
    const winners = inPot.filter((s) => scores[s] === best);
    lastWinners = winners;
    const share = Math.floor(pot / winners.length);
    let odd = pot - share * winners.length;
    // Odd chips go to the first winners left of the button, as they do at a table.
    const byPosition = [...winners].sort(
      (a, b) => ((a - state.button - 1 + n) % n) - ((b - state.button - 1 + n) % n)
    );
    for (const s of byPosition) {
      won[s] += share + (odd > 0 ? 1 : 0);
      if (odd > 0) odd--;
    }
  }

  for (let s = 0; s < n; s++) state.stacks[s] += won[s];
  // Paid out: nothing is in front of anyone any more.
  state.totals = new Array(n).fill(0);
  state.bets = new Array(n).fill(0);

  state.lastHand = {
    hand: state.hand,
    board: [...state.board],
    shown: showdown
      ? contenders.map((s) => ({
          seat: s,
          cards: [...state.holes[s]],
          hand: describeScore(scores[s]),
        }))
      : [],
    won: won
      .map((amount, seat) => ({ seat, amount, hand: showdown ? describeScore(scores[seat]) : null }))
      .filter((w) => w.amount > 0),
  };

  const standing = state.stacks.map((_, s) => s).filter((s) => state.stacks[s] > 0);
  if (standing.length === 1) {
    state.winner = standing[0];
    state.toAct = null;
    return;
  }

  const nextButton = nextSeatWith(state, state.button, (s) => state.stacks[s] > 0)!;
  dealHand(state, state.hand + 1, nextButton);
}

/* ---- what a seat may do ------------------------------------------------- */

export type Options = {
  canCheck: boolean;
  /** Chips it costs to call, capped at the stack. 0 when there is nothing to call. */
  callCost: number;
  canRaise: boolean;
  /** Smallest and largest legal `to` for a raise. Equal when only all-in is left. */
  minTo: number;
  maxTo: number;
  pot: number;
};

export function potSize(state: Pick<PokerState, "totals">): number {
  return state.totals.reduce((a, b) => a + b, 0);
}

export function optionsFor(state: Omit<PokerState, "seeds" | "deck" | "holes">, seat: PlayerIndex): Options {
  const owed = Math.max(0, state.toMatch - state.bets[seat]);
  const stack = state.stacks[seat];
  const maxTo = state.bets[seat] + stack;
  const others = state.stacks
    .map((_, s) => s)
    .filter((s) => s !== seat && state.dealt[s] && !state.folded[s] && state.stacks[s] > 0);
  const fullMin = state.toMatch + state.minRaise;
  return {
    canCheck: owed === 0,
    callCost: Math.min(owed, stack),
    // Raising needs chips beyond the call, a fresh option to act, and somebody
    // left with chips to answer it.
    canRaise: !state.acted[seat] && maxTo > state.toMatch && others.length > 0,
    minTo: Math.min(fullMin, maxTo),
    maxTo,
    pot: potSize(state),
  };
}

/* ---- the game ----------------------------------------------------------- */

function copy(state: PokerState): PokerState {
  return {
    ...state,
    stacks: [...state.stacks],
    dealt: [...state.dealt],
    holes: state.holes.map((h) => [...h]),
    board: [...state.board],
    deck: [...state.deck],
    folded: [...state.folded],
    bets: [...state.bets],
    totals: [...state.totals],
    acted: [...state.acted],
    lastAction: [...(state.lastAction ?? [])],
    log: [...state.log],
  };
}

export function createPoker(firstPlayer: PlayerIndex, playerCount: number, seeds?: number[]): PokerState {
  const n = playerCount;
  const state: PokerState = {
    seeds: seeds ?? freshSeeds(),
    deck: [],
    players: n,
    stacks: new Array(n).fill(STARTING_STACK),
    hand: 0,
    button: firstPlayer,
    sb: 0,
    bb: 0,
    dealt: [],
    holes: [],
    board: [],
    street: "preflop",
    folded: [],
    bets: [],
    totals: [],
    toMatch: 0,
    minRaise: 0,
    acted: [],
    toAct: null,
    lastAction: [],
    sbSeat: 0,
    bbSeat: 0,
    log: [],
    lastHand: null,
    winner: null,
  };
  // `firstPlayer` takes the button; heads-up that also makes them first to act.
  dealHand(state, 1, firstPlayer);
  return state;
}

export function applyPoker(state: PokerState, player: PlayerIndex, move: PokerAction): MoveOutcome<PokerState> {
  if (state.winner !== null) return { ok: false, error: "The game is over" };
  if (state.toAct !== player) return { ok: false, error: "Not your turn" };
  if (!move || typeof move !== "object") return { ok: false, error: "Malformed move" };

  const next = copy(state);
  const options = optionsFor(next, player);
  const who = `{${player}}`;

  switch (move.type) {
    case "fold":
      next.folded[player] = true;
      next.lastAction[player] = "Fold";
      next.log.push(`${who} folds`);
      break;
    case "check":
      if (!options.canCheck) return { ok: false, error: `There is ${options.callCost} to call` };
      next.lastAction[player] = "Check";
      next.log.push(`${who} checks`);
      break;
    case "call": {
      if (options.callCost === 0) return { ok: false, error: "Nothing to call — check instead" };
      post(next, player, options.callCost);
      next.lastAction[player] = next.stacks[player] === 0 ? "All in" : `Call ${options.callCost}`;
      next.log.push(
        `${who} calls ${options.callCost}${next.stacks[player] === 0 ? " — all in" : ""}`
      );
      break;
    }
    case "raise": {
      const to = move.to;
      if (!Number.isInteger(to)) return { ok: false, error: "Raise by a whole number of chips" };
      if (!options.canRaise) return { ok: false, error: "You can't raise here" };
      if (to > options.maxTo) return { ok: false, error: "You don't have that many chips" };
      if (to < options.minTo) return { ok: false, error: `The smallest raise is to ${options.minTo}` };
      const increment = to - next.toMatch;
      const full = increment >= next.minRaise;
      const opening = next.toMatch === 0;
      post(next, player, to - next.bets[player]);
      if (full) {
        next.minRaise = increment;
        // A full raise reopens the betting for everyone else.
        next.acted = next.acted.map(() => false);
      }
      next.toMatch = to;
      const allIn = next.stacks[player] === 0 ? " — all in" : "";
      next.lastAction[player] = allIn ? "All in" : opening ? `Bet ${to}` : `Raise ${to}`;
      next.log.push(`${who} ${opening ? "bets" : "raises to"} ${to}${allIn}`);
      break;
    }
    default:
      return { ok: false, error: "Unknown action" };
  }
  next.acted[player] = true;
  next.log = next.log.slice(-8);

  if (roundIsOver(next) || next.folded.filter((f, s) => !f && next.dealt[s]).length === 1) {
    finishRound(next);
  } else {
    next.toAct = nextSeatWith(
      next,
      player,
      (s) => canBet(next, s) && (!next.acted[s] || next.bets[s] < next.toMatch)
    );
  }
  return { ok: true, state: next };
}

export function viewPoker(state: PokerState, viewer: PlayerIndex): PokerView {
  // Destructured out, never copied across: the seeds would replay every deck.
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const { seeds, deck, holes, ...rest } = state;
  return {
    ...rest,
    viewer,
    holes: holes.map((cards, seat) => (seat === viewer ? [...cards] : cards.map(() => -1))),
  };
}

/* ---- the bot ------------------------------------------------------------ */

/**
 * Win probability against `opponents` random hands, by simulation.
 *
 * Runs only in the player's own browser, so it may use Math.random and take a
 * few milliseconds. It also never reads anyone else's cards: the bot is handed
 * the full state, but deals the unknowns out of a deck it builds itself.
 */
function equity(hole: number[], board: number[], opponents: number, samples = 250): number {
  const known = new Set([...hole, ...board]);
  const pool = Array.from({ length: 52 }, (_, i) => i).filter((c) => !known.has(c));
  let score = 0;
  for (let i = 0; i < samples; i++) {
    // Partial shuffle: only as many cards as this sample needs.
    const need = 5 - board.length + opponents * 2;
    for (let j = 0; j < need; j++) {
      const k = j + Math.floor(Math.random() * (pool.length - j));
      [pool[j], pool[k]] = [pool[k], pool[j]];
    }
    const runout = [...board, ...pool.slice(0, 5 - board.length)];
    const mine = bestScore([...hole, ...runout]);
    let beaten = false;
    let ties = 0;
    for (let o = 0; o < opponents; o++) {
      const at = 5 - board.length + o * 2;
      const theirs = bestScore([pool[at], pool[at + 1], ...runout]);
      if (theirs > mine) {
        beaten = true;
        break;
      }
      if (theirs === mine) ties++;
    }
    if (!beaten) score += 1 / (ties + 1);
  }
  return score / samples;
}

/** A plain, honest player: bets its equity, calls on pot odds, bluffs now and then. */
export function botMove(state: PokerState, seat: PlayerIndex): PokerAction | null {
  if (state.toAct !== seat || state.winner !== null) return null;
  const options = optionsFor(state, seat);
  const opponents = state.stacks
    .map((_, s) => s)
    .filter((s) => s !== seat && live(state, s)).length;
  const eq = equity(state.holes[seat], state.board, Math.max(1, opponents));
  const pot = options.pot;

  const raiseTo = (fraction: number): PokerAction => {
    const target = state.toMatch + Math.max(options.minTo - state.toMatch, Math.round(pot * fraction));
    return { type: "raise", to: Math.max(options.minTo, Math.min(options.maxTo, target)) };
  };

  const strong = 0.5 + 0.35 / Math.max(1, opponents);
  const good = 0.35 + 0.3 / Math.max(1, opponents);

  if (options.canRaise && eq > strong) return raiseTo(eq > strong + 0.15 ? 1 : 0.6);
  if (options.canRaise && eq > good && Math.random() < 0.35) return raiseTo(0.5);
  if (options.canCheck) {
    if (options.canRaise && Math.random() < 0.1) return raiseTo(0.5); // the occasional stab
    return { type: "check" };
  }
  const odds = options.callCost / (pot + options.callCost);
  if (eq >= odds + 0.03) return { type: "call" };
  return { type: "fold" };
}

export const poker: GameDef<PokerState, PokerAction, PokerView> = {
  id: "poker",
  name: "Poker",
  tagline: "Hold'em, last stack standing",
  blurb:
    "No-limit Texas Hold'em. Everyone starts with 1,000 chips and the blinds rise every eight hands — take every chip at the table to win.",
  estMinutes: 20,
  seats: [2, 3, 4],

  createInitial(firstPlayer, _gameIndex, playerCount) {
    return createPoker(firstPlayer, playerCount ?? 2);
  },

  currentPlayer(state) {
    return state.winner === null ? state.toAct : null;
  },

  applyMove: applyPoker,

  bot: botMove,

  result(state): GameResult {
    return state.winner === null ? { over: false } : { over: true, winner: state.winner };
  },

  view: viewPoker,

  statusFor(state, viewer) {
    if (state.winner !== null) return null;
    if (state.toAct === viewer) {
      const owed = optionsFor(state, viewer).callCost;
      return owed > 0 ? `Your action — ${owed} to call` : "Your action";
    }
    return null;
  },
};
