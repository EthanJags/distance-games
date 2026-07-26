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
