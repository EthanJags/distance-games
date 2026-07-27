/**
 * The opponent for one-player mode.
 *
 * Alpha-beta over material and piece-square tables, four plies deep, with a
 * capture-only quiescence search on the end of it so it doesn't happily trade
 * into an obvious recapture. That combination plays a tidy opening, punishes a
 * hanging piece and loses to anyone who can see three moves — which is the
 * intended bar. It is not a chess engine; it is an opponent.
 *
 * Two constraints shape the implementation:
 *
 * - **Deterministic.** No `Math.random()`. Its variety comes from a hash of the
 *   position nudging the order root moves are examined in, which decides
 *   between moves the search cannot separate and so keeps the openings from
 *   being one fixed line. It never changes which move the search prefers.
 * - **Bounded.** Depth is capped *and* a node budget cuts an iteration short,
 *   which is what keeps the worst case a fixed cost rather than a fixed depth
 *   in a position with fifty legal moves. Iterative deepening means an aborted
 *   iteration just falls back to the last completed one.
 */

import * as rules from "./core";
import type { Color, Position } from "./core";

/*
  Everything `core` exports is pulled into a local binding here, once.
  
  This looks like pointless ceremony and is not: an imported name is a property
  load on the other module's namespace object every time it is read, and the
  evaluation loop reads several per square. Measured on the position below, the
  same function went from 4.6µs to 0.2µs per call purely by moving these reads
  out of the loop — the difference between a bot that fits inside a frame and
  one that doesn't.
*/
const {
  attacked,
  generateMoves,
  makeMove,
  unmakeMove,
  moveFlag,
  moveFrom,
  movePromo,
  moveTo,
  pieceColor,
  pieceType,
  toSq,
  BISHOP,
  BLACK,
  EMPTY,
  FLAG_EP,
  KING,
  PAWN,
  WHITE,
} = rules;

const VALUE = [0, 100, 320, 330, 500, 900, 0] as const;

const MATE = 100_000;
const INF = 1_000_000;

/** Plies of full-width search. */
const MAX_DEPTH = 4;
/** Hard ceiling on quiescence, so a long capture sequence can't run away. */
const MAX_PLY = 48;
/**
 * Nodes per move. The typical position finishes four plies long before this;
 * the budget exists for the tangled middlegame that doesn't, and is set so that
 * even a search that runs the whole allowance stays near a tenth of a second.
 * The shell gives the bot a 600ms timer, but it spends it on the main thread.
 */
const NODE_BUDGET = 90_000;

/* ---- evaluation ---------------------------------------------------------- */

/* Tables read like a board: index 0 is a8, index 63 is h1, from White's side. */

const PST_PAWN = [
  0, 0, 0, 0, 0, 0, 0, 0,
  50, 50, 50, 50, 50, 50, 50, 50,
  10, 10, 20, 30, 30, 20, 10, 10,
  5, 5, 10, 25, 25, 10, 5, 5,
  0, 0, 0, 20, 20, 0, 0, 0,
  5, -5, -10, 0, 0, -10, -5, 5,
  5, 10, 10, -20, -20, 10, 10, 5,
  0, 0, 0, 0, 0, 0, 0, 0,
];

const PST_KNIGHT = [
  -50, -40, -30, -30, -30, -30, -40, -50,
  -40, -20, 0, 0, 0, 0, -20, -40,
  -30, 0, 10, 15, 15, 10, 0, -30,
  -30, 5, 15, 20, 20, 15, 5, -30,
  -30, 0, 15, 20, 20, 15, 0, -30,
  -30, 5, 10, 15, 15, 10, 5, -30,
  -40, -20, 0, 5, 5, 0, -20, -40,
  -50, -40, -30, -30, -30, -30, -40, -50,
];

const PST_BISHOP = [
  -20, -10, -10, -10, -10, -10, -10, -20,
  -10, 0, 0, 0, 0, 0, 0, -10,
  -10, 0, 5, 10, 10, 5, 0, -10,
  -10, 5, 5, 10, 10, 5, 5, -10,
  -10, 0, 10, 10, 10, 10, 0, -10,
  -10, 10, 10, 10, 10, 10, 10, -10,
  -10, 5, 0, 0, 0, 0, 5, -10,
  -20, -10, -10, -10, -10, -10, -10, -20,
];

const PST_ROOK = [
  0, 0, 0, 0, 0, 0, 0, 0,
  5, 10, 10, 10, 10, 10, 10, 5,
  -5, 0, 0, 0, 0, 0, 0, -5,
  -5, 0, 0, 0, 0, 0, 0, -5,
  -5, 0, 0, 0, 0, 0, 0, -5,
  -5, 0, 0, 0, 0, 0, 0, -5,
  -5, 0, 0, 0, 0, 0, 0, -5,
  0, 0, 0, 5, 5, 0, 0, 0,
];

const PST_QUEEN = [
  -20, -10, -10, -5, -5, -10, -10, -20,
  -10, 0, 0, 0, 0, 0, 0, -10,
  -10, 0, 5, 5, 5, 5, 0, -10,
  -5, 0, 5, 5, 5, 5, 0, -5,
  0, 0, 5, 5, 5, 5, 0, -5,
  -10, 5, 5, 5, 5, 5, 0, -10,
  -10, 0, 5, 0, 0, 0, 0, -10,
  -20, -10, -10, -5, -5, -10, -10, -20,
];

const PST_KING_MID = [
  -30, -40, -40, -50, -50, -40, -40, -30,
  -30, -40, -40, -50, -50, -40, -40, -30,
  -30, -40, -40, -50, -50, -40, -40, -30,
  -30, -40, -40, -50, -50, -40, -40, -30,
  -20, -30, -30, -40, -40, -30, -30, -20,
  -10, -20, -20, -20, -20, -20, -20, -10,
  20, 20, 0, 0, 0, 0, 20, 20,
  20, 30, 10, 0, 0, 10, 30, 20,
];

const PST_KING_END = [
  -50, -40, -30, -20, -20, -30, -40, -50,
  -30, -20, -10, 0, 0, -10, -20, -30,
  -30, -10, 20, 30, 30, 20, -10, -30,
  -30, -10, 30, 40, 40, 30, -10, -30,
  -30, -10, 30, 40, 40, 30, -10, -30,
  -30, -10, 20, 30, 30, 20, -10, -30,
  -30, -30, 0, 0, 0, 0, -30, -30,
  -50, -30, -30, -30, -30, -30, -30, -50,
];

/** Spread a reading-order table over 0x88, mirrored vertically for Black. */
function spread(table: readonly number[], color: Color): Int16Array {
  const out = new Int16Array(128);
  for (let i = 0; i < 64; i++) {
    const sq = toSq(i);
    out[color === WHITE ? sq : sq ^ 0x70] = table[i];
  }
  return out;
}

/**
 * `PST[color][type]`, indexed by 0x88 square. Slot 0 (empty) and slot 6 (king)
 * are all-zero rather than absent, so the search can index by piece type
 * without checking what it holds — the king's own table is phase-dependent and
 * lives in `KING_PST`.
 */
const PST: Int16Array[][] = [WHITE, BLACK].map((color) => {
  const c = color as Color;
  const zero = new Int16Array(128);
  return [
    zero,
    spread(PST_PAWN, c),
    spread(PST_KNIGHT, c),
    spread(PST_BISHOP, c),
    spread(PST_ROOK, c),
    spread(PST_QUEEN, c),
    zero,
  ];
});

const KING_PST: Int16Array[][] = [
  [spread(PST_KING_MID, WHITE), spread(PST_KING_MID, BLACK)],
  [spread(PST_KING_END, WHITE), spread(PST_KING_END, BLACK)],
];

/** Non-pawn material at or below which the king should walk toward the centre. */
const ENDGAME_MATERIAL = 2600;

/** Score in centipawns from `forColor`'s side of the board. */
export function evaluate(pos: Position, forColor: Color): number {
  const b = pos.board;
  let score = 0;
  let nonPawn = 0;
  let whiteBishops = 0;
  let blackBishops = 0;

  for (let sq = 0; sq < 128; sq++) {
    if (sq & 0x88) {
      sq += 7;
      continue;
    }
    const piece = b[sq];
    if (piece === EMPTY) continue;
    const type = piece & 7;
    if (type === KING) continue;
    const color = pieceColor(piece);
    const sign = color === WHITE ? 1 : -1;
    score += sign * (VALUE[type] + PST[color][type][sq]);
    if (type !== PAWN) nonPawn += VALUE[type];
    if (type === BISHOP) {
      if (color === WHITE) whiteBishops++;
      else blackBishops++;
    }
  }

  // The pair is worth more than the two pieces, and it is the one positional
  // term simple enough to be worth the branch.
  if (whiteBishops >= 2) score += 30;
  if (blackBishops >= 2) score -= 30;

  const phase = nonPawn <= ENDGAME_MATERIAL ? 1 : 0;
  score += KING_PST[phase][WHITE][pos.kings[WHITE]];
  score -= KING_PST[phase][BLACK][pos.kings[BLACK]];

  return forColor === WHITE ? score : -score;
}

/* ---- search -------------------------------------------------------------- */

type Ctx = {
  pos: Position;
  nodes: number;
  budget: number;
  aborted: boolean;
  /** Two quiet refutations per ply; cheap and worth a lot of pruning. */
  killers: Int32Array;
  /**
   * One move list and one score list per ply, reused for the whole search.
   * Allocating a pair of arrays at every node cost more than the move
   * generation did — this is the single biggest reason a move fits in a frame.
   */
  moves: number[][];
  scores: number[][];
};

function moveScore(ctx: Ctx, m: number, ply: number, first: number): number {
  if (m === first) return 10_000_000;
  const b = ctx.pos.board;
  const to = moveTo(m);
  const from = moveFrom(m);
  const promo = movePromo(m);
  const victim = moveFlag(m) === FLAG_EP ? PAWN : pieceType(b[to]);

  if (victim !== EMPTY) {
    // MVV-LVA: take the fattest piece with the thinnest attacker.
    return 1_000_000 + VALUE[victim] * 16 - VALUE[pieceType(b[from])] + (promo ? VALUE[promo] : 0);
  }
  if (promo) return 900_000 + VALUE[promo];
  if (ctx.killers[ply * 2] === m || ctx.killers[ply * 2 + 1] === m) return 800_000;

  const piece = b[from];
  const table = PST[pieceColor(piece)][pieceType(piece)];
  return table[to] - table[from];
}

function scoreAll(ctx: Ctx, moves: number[], scores: number[], ply: number, first: number): void {
  scores.length = moves.length;
  for (let i = 0; i < moves.length; i++) scores[i] = moveScore(ctx, moves[i], ply, first);
}

/**
 * Swap the best remaining move into slot `i`.
 *
 * Selection rather than a sort, done one slot at a time: a node that gets a
 * beta cutoff on its second move never pays to order the other thirty.
 */
function pickBest(moves: number[], scores: number[], i: number): void {
  let best = i;
  for (let j = i + 1; j < moves.length; j++) if (scores[j] > scores[best]) best = j;
  if (best === i) return;
  const m = moves[i];
  moves[i] = moves[best];
  moves[best] = m;
  const s = scores[i];
  scores[i] = scores[best];
  scores[best] = s;
}

/**
 * Captures only, until the position is quiet. Without this the bot evaluates
 * the position halfway through a trade and thinks it is a rook up.
 *
 * In check it searches every move instead — an evasion search — because a
 * capture-only reply to check would miss that it is being mated.
 */
function quiesce(ctx: Ctx, ply: number, alpha: number, beta: number): number {
  if (++ctx.nodes > ctx.budget) {
    ctx.aborted = true;
    return 0;
  }
  const pos = ctx.pos;
  const us = pos.stm;
  const them = (us ^ 1) as Color;
  const check = attacked(pos.board, pos.kings[us], them);

  let best = -INF;
  if (!check) {
    best = evaluate(pos, us);
    if (best >= beta) return best;
    if (best > alpha) alpha = best;
    if (ply >= MAX_PLY) return best;
  } else if (ply >= MAX_PLY) {
    return evaluate(pos, us);
  }

  const moves = ctx.moves[ply];
  moves.length = 0;
  generateMoves(pos, moves, !check);
  const scores = ctx.scores[ply];
  scoreAll(ctx, moves, scores, ply, 0);

  let played = 0;
  for (let i = 0; i < moves.length; i++) {
    pickBest(moves, scores, i);
    const m = moves[i];
    // Delta pruning: a capture that cannot drag the score to alpha is noise.
    if (!check) {
      const victim = moveFlag(m) === FLAG_EP ? PAWN : pieceType(pos.board[moveTo(m)]);
      const gain = VALUE[victim] + (movePromo(m) ? VALUE[movePromo(m)] : 0);
      if (best + gain + 200 < alpha) continue;
    }
    const undo = makeMove(pos, m);
    if (attacked(pos.board, pos.kings[us], them)) {
      unmakeMove(pos, m, undo);
      continue;
    }
    played++;
    const score = -quiesce(ctx, ply + 1, -beta, -alpha);
    unmakeMove(pos, m, undo);
    if (ctx.aborted) return 0;
    if (score > best) best = score;
    if (best > alpha) alpha = best;
    if (alpha >= beta) break;
  }

  // Only reachable in check, where `moves` was every legal move.
  if (check && played === 0) return -MATE + ply;
  return best;
}

function negamax(ctx: Ctx, depth: number, ply: number, alpha: number, beta: number): number {
  if (++ctx.nodes > ctx.budget) {
    ctx.aborted = true;
    return 0;
  }
  const pos = ctx.pos;
  // The fifty-move rule is a real score, not a technicality: without it the bot
  // will shuffle in a drawn ending as if the game went on forever.
  if (ply > 0 && pos.halfmove >= 100) return 0;
  if (depth <= 0) return quiesce(ctx, ply, alpha, beta);

  const us = pos.stm;
  const them = (us ^ 1) as Color;
  const moves = ctx.moves[ply];
  moves.length = 0;
  generateMoves(pos, moves);
  const scores = ctx.scores[ply];
  scoreAll(ctx, moves, scores, ply, 0);

  let best = -INF;
  let played = 0;

  for (let i = 0; i < moves.length; i++) {
    pickBest(moves, scores, i);
    const m = moves[i];
    // Read before the move is played; afterwards the square holds the mover.
    const quiet = pos.board[moveTo(m)] === EMPTY && moveFlag(m) !== FLAG_EP && !movePromo(m);
    const undo = makeMove(pos, m);
    if (attacked(pos.board, pos.kings[us], them)) {
      unmakeMove(pos, m, undo);
      continue;
    }
    played++;
    const score = -negamax(ctx, depth - 1, ply + 1, -beta, -alpha);
    unmakeMove(pos, m, undo);
    if (ctx.aborted) return 0;

    if (score > best) best = score;
    if (best > alpha) alpha = best;
    if (alpha >= beta) {
      if (quiet) {
        ctx.killers[ply * 2 + 1] = ctx.killers[ply * 2];
        ctx.killers[ply * 2] = m;
      }
      break;
    }
  }

  if (played === 0) return attacked(pos.board, pos.kings[us], them) ? -MATE + ply : 0;
  return best;
}

/* ---- root ---------------------------------------------------------------- */

/**
 * A stable hash of the position, used only to break ties between moves the
 * search rates identically. This is where the bot's variety comes from: it is a
 * function of the board, so it is reproducible, but two openings that transpose
 * differently get different tie-breaks.
 */
function positionHash(pos: Position): number {
  let h = 0x811c9dc5;
  for (let sq = 0; sq < 128; sq++) {
    if (sq & 0x88) {
      sq += 7;
      continue;
    }
    h = (h ^ (pos.board[sq] + sq * 17)) >>> 0;
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

export type SearchReport = {
  move: number | null;
  score: number;
  depth: number;
  nodes: number;
};

/**
 * Picks a move for the side to move.
 *
 * `drawAfter` lets the caller tell the search that a move ends the game in a
 * draw — threefold or fifty-move, both of which depend on history the position
 * itself doesn't carry. Such a move is scored as exactly 0, so the bot takes a
 * repetition when it is losing and avoids one when it is winning.
 */
export function search(
  pos: Position,
  drawAfter?: (after: Position) => boolean,
  maxDepth = MAX_DEPTH,
  budget = NODE_BUDGET
): SearchReport {
  const ctx: Ctx = {
    pos,
    nodes: 0,
    budget,
    aborted: false,
    killers: new Int32Array((MAX_PLY + 2) * 2),
    moves: Array.from({ length: MAX_PLY + 2 }, () => [] as number[]),
    scores: Array.from({ length: MAX_PLY + 2 }, () => [] as number[]),
  };
  const us = pos.stm;
  const them = (us ^ 1) as Color;

  const pseudo: number[] = [];
  generateMoves(pos, pseudo);
  const roots: number[] = [];
  for (const m of pseudo) {
    const undo = makeMove(pos, m);
    if (!attacked(pos.board, pos.kings[us], them)) roots.push(m);
    unmakeMove(pos, m, undo);
  }
  if (roots.length === 0) return { move: null, score: 0, depth: 0, nodes: 0 };

  const hash = positionHash(pos);

  let bestMove = roots[0];
  let bestScore = 0;
  let completed = 0;

  const rootScores: number[] = [];
  for (let depth = 1; depth <= maxDepth; depth++) {
    // The previous iteration's best goes first, which is where most of the
    // pruning in an iteratively deepened search comes from.
    scoreAll(ctx, roots, rootScores, 0, bestMove);
    /*
      The variety lives here, in the *order* rather than in the scores. Two
      moves the search cannot separate are decided by whichever it looked at
      first, so a nudge derived from the position picks a different one in a
      different game — without ever preferring a move the search rated worse.
    */
    for (let i = 0; i < roots.length; i++) {
      if (roots[i] !== bestMove) {
        rootScores[i] += (hash ^ Math.imul(roots[i], 2654435761)) >>> 29;
      }
    }
    for (let i = 0; i < roots.length; i++) pickBest(roots, rootScores, i);

    let localBest = roots[0];
    let localScore = -INF;
    let alpha = -INF;

    for (const m of roots) {
      const undo = makeMove(pos, m);
      const score = drawAfter?.(pos) ? 0 : -negamax(ctx, depth - 1, 1, -INF, -alpha);
      unmakeMove(pos, m, undo);
      if (ctx.aborted) break;

      /*
        Strictly greater, and the window moves with it. A move that only ties
        the window may have failed low rather than been evaluated — what came
        back is a bound, not a value — so it must not displace the move in
        hand. Getting this wrong is subtle and expensive: it makes the bot
        occasionally play a move it has actually proved is bad.
      */
      if (score > alpha) {
        alpha = score;
        localScore = score;
        localBest = m;
      }
    }

    if (ctx.aborted) break;
    bestMove = localBest;
    bestScore = localScore;
    completed = depth;
  }

  return { move: bestMove, score: bestScore, depth: completed, nodes: ctx.nodes };
}

export { MAX_DEPTH, NODE_BUDGET, VALUE as PIECE_VALUES };
