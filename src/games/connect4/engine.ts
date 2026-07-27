import type { GameDef, GameResult, MoveOutcome, PlayerIndex } from "../types";

export const C4_ROWS = 6;
export const C4_COLS = 7;

export type Connect4State = {
  /** Row-major, index = r * COLS + c. Row 0 is the top. */
  board: (PlayerIndex | null)[];
  turn: PlayerIndex;
  winner: PlayerIndex | null;
  winningLine: number[] | null;
  lastMove: number | null;
  moveCount: number;
};

export type Connect4Move = { col: number };

const DIRECTIONS = [
  [0, 1], // horizontal
  [1, 0], // vertical
  [1, 1], // diagonal down-right
  [1, -1], // diagonal down-left
] as const;

function findWinningLine(board: (PlayerIndex | null)[], idx: number): number[] | null {
  const player = board[idx];
  if (player === null) return null;
  const r0 = Math.floor(idx / C4_COLS);
  const c0 = idx % C4_COLS;

  for (const [dr, dc] of DIRECTIONS) {
    const line = [idx];
    // Walk both ways from the placed disc.
    for (const sign of [1, -1]) {
      let r = r0 + dr * sign;
      let c = c0 + dc * sign;
      while (
        r >= 0 &&
        r < C4_ROWS &&
        c >= 0 &&
        c < C4_COLS &&
        board[r * C4_COLS + c] === player
      ) {
        line.push(r * C4_COLS + c);
        r += dr * sign;
        c += dc * sign;
      }
    }
    if (line.length >= 4) return line.sort((a, b) => a - b);
  }
  return null;
}

/* ---- bot ---------------------------------------------------------------- */

/** Lowest empty row in a column, as a board index, or -1 when the column is full. */
function landingIn(board: (PlayerIndex | null)[], col: number): number {
  for (let r = C4_ROWS - 1; r >= 0; r--) {
    const idx = r * C4_COLS + col;
    if (board[idx] === null) return idx;
  }
  return -1;
}

/** Centre-out. Alpha-beta prunes far more when the best move is tried first. */
const SEARCH_ORDER = [3, 2, 4, 1, 5, 0, 6] as const;

/**
 * Every run of four cells on the board, precomputed once. Scoring positions
 * means walking these, and rebuilding the list per node would dominate the
 * search.
 */
const WINDOWS: readonly number[][] = (() => {
  const out: number[][] = [];
  for (let r = 0; r < C4_ROWS; r++) {
    for (let c = 0; c < C4_COLS; c++) {
      for (const [dr, dc] of DIRECTIONS) {
        const endR = r + dr * 3;
        const endC = c + dc * 3;
        if (endR < 0 || endR >= C4_ROWS || endC < 0 || endC >= C4_COLS) continue;
        out.push([0, 1, 2, 3].map((i) => (r + dr * i) * C4_COLS + (c + dc * i)));
      }
    }
  }
  return out;
})();

/** A disc's worth by column: the centre sits in the most windows. */
const COLUMN_VALUE = [1, 2, 3, 5, 3, 2, 1] as const;

/**
 * Plies searched. Four is deliberate: enough to see a trap two moves out, not
 * enough to see one built three, which is where a decent player beats it — a
 * deeper search of this same evaluation takes the majority of games off it.
 * It also keeps a move to ~2ms, well inside a frame.
 */
const BOT_DEPTH = 4;
/** Above any heuristic total, so a forced win always outranks a pretty board. */
const WIN_VALUE = 1_000_000;

/** Position score from `me`'s side of the table. */
function evaluate(board: (PlayerIndex | null)[], me: PlayerIndex): number {
  let score = 0;

  for (const window of WINDOWS) {
    let mine = 0;
    let theirs = 0;
    for (const idx of window) {
      const cell = board[idx];
      if (cell === me) mine++;
      else if (cell !== null) theirs++;
    }
    // A window both sides occupy is dead for both — nobody can ever fill it.
    if (mine > 0 && theirs > 0) continue;
    if (mine === 3) score += 50;
    else if (mine === 2) score += 8;
    else if (mine === 1) score += 1;
    else if (theirs === 3) score -= 60; // their threats hurt more than ours help: we move second on them
    else if (theirs === 2) score -= 10;
    else if (theirs === 1) score -= 1;
  }

  for (let i = 0; i < board.length; i++) {
    const cell = board[i];
    if (cell === null) continue;
    score += (cell === me ? 1 : -1) * COLUMN_VALUE[i % C4_COLS];
  }
  return score;
}

/**
 * Negamax with alpha-beta. Scores are always from the side to move, so the
 * recursion negates rather than carrying a min/max flag.
 *
 * `ply` only shapes wins: subtracting it makes a win in three beat the same win
 * in five, which stops the bot dawdling once it has one.
 */
function negamax(
  board: (PlayerIndex | null)[],
  me: PlayerIndex,
  depth: number,
  ply: number,
  alpha: number,
  beta: number
): number {
  if (depth === 0) return evaluate(board, me);
  const them: PlayerIndex = me === 0 ? 1 : 0;

  let best = -Infinity;
  let played = false;

  for (const col of SEARCH_ORDER) {
    const landing = landingIn(board, col);
    if (landing === -1) continue;
    played = true;

    board[landing] = me;
    let score: number;
    if (findWinningLine(board, landing)) score = WIN_VALUE - ply;
    else score = -negamax(board, them, depth - 1, ply + 1, -beta, -alpha);
    board[landing] = null;

    if (score > best) best = score;
    if (best > alpha) alpha = best;
    if (alpha >= beta) break; // the opponent would never let us get here
  }

  return played ? best : 0; // full board, nobody won
}

export const connect4: GameDef<Connect4State, Connect4Move, Connect4State> = {
  id: "connect4",
  name: "Connect Four",
  tagline: "Four in a row wins",
  blurb: "Drop discs down the columns. First to line up four — across, down, or diagonally — takes it.",
  estMinutes: 4,

  createInitial(firstPlayer): Connect4State {
    return {
      board: Array<PlayerIndex | null>(C4_ROWS * C4_COLS).fill(null),
      turn: firstPlayer,
      winner: null,
      winningLine: null,
      lastMove: null,
      moveCount: 0,
    };
  },

  currentPlayer(state) {
    if (state.winner !== null || state.moveCount === C4_ROWS * C4_COLS) return null;
    return state.turn;
  },

  applyMove(state, player, move): MoveOutcome<Connect4State> {
    if (state.winner !== null) return { ok: false, error: "Game is already over" };
    if (state.turn !== player) return { ok: false, error: "Not your turn" };

    const col = move?.col;
    if (!Number.isInteger(col) || col < 0 || col >= C4_COLS) {
      return { ok: false, error: "Invalid column" };
    }

    // Discs fall to the lowest empty cell in the column.
    let landing = -1;
    for (let r = C4_ROWS - 1; r >= 0; r--) {
      if (state.board[r * C4_COLS + col] === null) {
        landing = r * C4_COLS + col;
        break;
      }
    }
    if (landing === -1) return { ok: false, error: "That column is full" };

    const board = state.board.slice();
    board[landing] = player;
    const winningLine = findWinningLine(board, landing);

    return {
      ok: true,
      state: {
        board,
        turn: player === 0 ? 1 : 0,
        winner: winningLine ? player : null,
        winningLine,
        lastMove: landing,
        moveCount: state.moveCount + 1,
      },
    };
  },

  /**
   * Takes a win, refuses a loss, and searches a few plies for everything else.
   *
   * The two immediate checks are separate from the search on purpose: they are
   * the moves a player *notices* being missed, so they shouldn't depend on the
   * depth staying where it is. `seat` is unread — the shell only calls this for
   * the side to move, and dropping a disc for anyone else would be rejected.
   */
  bot(state) {
    if (state.winner !== null || state.moveCount === C4_ROWS * C4_COLS) return null;
    const me = state.turn;
    const them: PlayerIndex = me === 0 ? 1 : 0;
    const board = state.board.slice();

    const playable = SEARCH_ORDER.filter((col) => landingIn(board, col) !== -1);
    if (playable.length === 0) return null;

    for (const player of [me, them]) {
      for (const col of playable) {
        const landing = landingIn(board, col);
        board[landing] = player;
        const wins = findWinningLine(board, landing) !== null;
        board[landing] = null;
        // Their winning square is our blocking square — same cell either way.
        if (wins) return { col };
      }
    }

    let bestCol = playable[0];
    let bestScore = -Infinity;
    for (const col of playable) {
      const landing = landingIn(board, col);
      board[landing] = me;
      const score = -negamax(board, them, BOT_DEPTH - 1, 1, -Infinity, Infinity);
      board[landing] = null;
      // Strictly greater keeps the centre-out order as the tie-break.
      if (score > bestScore) {
        bestScore = score;
        bestCol = col;
      }
    }
    return { col: bestCol };
  },

  result(state): GameResult {
    if (state.winner !== null) return { over: true, winner: state.winner };
    if (state.moveCount === C4_ROWS * C4_COLS) return { over: true, winner: null };
    return { over: false };
  },

  // Perfect information: both players see the same thing.
  view(state) {
    return state;
  },
};
