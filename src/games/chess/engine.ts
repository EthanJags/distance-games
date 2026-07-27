import type { GameDef, GameResult, MoveOutcome, PlayerIndex } from "../types";
import { search } from "./bot";
import {
  BISHOP,
  BLACK,
  castlingString,
  charToPiece,
  CASTLE_BK,
  CASTLE_BQ,
  CASTLE_WK,
  CASTLE_WQ,
  EMPTY,
  FLAG_EP,
  inCheck,
  KING,
  KNIGHT,
  legalMoves,
  makeMove,
  moveFlag,
  moveFrom,
  movePromo,
  moveTo,
  parseFen,
  PAWN,
  pieceChar,
  pieceColor,
  pieceType,
  QUEEN,
  ROOK,
  sanOf,
  toIndex,
  toSq,
  WHITE,
  type Color,
  type Position,
} from "./core";

/**
 * Chess.
 *
 * The rules live in `core.ts` as a mutable 0x88 board, because that is the
 * representation move generation wants. This file is the boundary: it converts
 * that into the plain, JSON-serialisable state the server stores in Redis and
 * back again. Nothing below ever hands a client anything but strings, numbers
 * and arrays.
 *
 * The two conventions worth stating up front:
 *
 * - **Squares are 0-63 in reading order**, index 0 = a8, index 63 = h1. That is
 *   FEN's order, so the board string is readable as a board.
 * - **Seats are not colours.** `whiteSeat` says which seat has the White
 *   pieces; the platform alternates who moves first between games in a room, so
 *   over a session each player gets White half the time. Seat 0 is red and seat
 *   1 is blue whichever side they are playing.
 */

export const START_FEN = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";

export type ChessSide = "w" | "b";

export type ChessStatus =
  | "playing"
  | "checkmate"
  | "stalemate"
  | "fifty-move"
  | "threefold"
  | "insufficient";

export type PromotionPiece = "q" | "r" | "b" | "n";

export type ChessMove = {
  from: number;
  to: number;
  /** Required exactly when the move lands a pawn on the last rank. */
  promotion?: PromotionPiece;
};

export type ChessState = {
  /** 64 chars in reading order; FEN letters, "." for an empty square. */
  board: string;
  /** The seat holding the White pieces. The other seat has Black. */
  whiteSeat: PlayerIndex;
  side: ChessSide;
  /** Castling rights as FEN spells them: a subset of "KQkq", or "-". */
  castling: string;
  /** Square a pawn may be captured on this move, 0-63, or -1. */
  ep: number;
  /** Plies since the last capture or pawn move. 100 is a draw. */
  halfmove: number;
  fullmove: number;
  /**
   * Position keys since the last irreversible move, current position included.
   * Threefold repetition is a property of the game, not of the board, so it has
   * to be carried. Clearing it on every capture, pawn move or lost castling
   * right keeps it bounded — the fifty-move rule caps it at 101 entries.
   */
  repetition: string[];
  lastMove: { from: number; to: number } | null;
  /** Square of the king that is in check right now, or -1. */
  checkSquare: number;
  /** Moves played, in algebraic notation. */
  san: string[];
  ply: number;
  status: ChessStatus;
  winner: PlayerIndex | null;
};

/** What the board needs to draw an affordance: destinations, and whether to ask. */
export type ChessLegalMove = { from: number; to: number; promotion: boolean };

const PROMO_CODES: Record<PromotionPiece, number> = { q: QUEEN, r: ROOK, b: BISHOP, n: KNIGHT };
const PROMO_CHARS: Record<number, PromotionPiece> = {
  [QUEEN]: "q",
  [ROOK]: "r",
  [BISHOP]: "b",
  [KNIGHT]: "n",
};

/* ---- state <-> position -------------------------------------------------- */

function boardString(pos: Position): string {
  let out = "";
  for (let i = 0; i < 64; i++) out += pieceChar(pos.board[toSq(i)]);
  return out;
}

/** Throws only on a state this engine did not produce. */
export function toPosition(state: ChessState): Position {
  const pos = parseFen(START_FEN);
  pos.board.fill(EMPTY);
  pos.kings = [-1, -1];

  for (let i = 0; i < 64; i++) {
    const piece = charToPiece(state.board[i]);
    if (piece === EMPTY) continue;
    const sq = toSq(i);
    pos.board[sq] = piece;
    if (pieceType(piece) === KING) pos.kings[pieceColor(piece)] = sq;
  }
  if (pos.kings[WHITE] < 0 || pos.kings[BLACK] < 0) throw new Error("Corrupt board: missing a king");

  const rights = state.castling;
  pos.castling =
    (rights.includes("K") ? CASTLE_WK : 0) |
    (rights.includes("Q") ? CASTLE_WQ : 0) |
    (rights.includes("k") ? CASTLE_BK : 0) |
    (rights.includes("q") ? CASTLE_BQ : 0);
  pos.stm = state.side === "b" ? BLACK : WHITE;
  pos.ep = state.ep < 0 ? -1 : toSq(state.ep);
  pos.halfmove = state.halfmove;
  pos.fullmove = state.fullmove;
  return pos;
}

/**
 * The identity of a position for repetition purposes: the pieces, the side to
 * move, castling rights, and the en-passant square *only when a capture on it
 * is actually available*. That last qualifier is FIDE's, and without it two
 * identical positions would count as different because one of them happened to
 * follow a double pawn push nobody could answer.
 */
function positionKey(pos: Position, legal: readonly number[]): string {
  const epLive = pos.ep >= 0 && legal.some((m) => moveFlag(m) === FLAG_EP);
  return `${boardString(pos)}|${pos.stm}|${castlingString(pos.castling)}|${epLive ? pos.ep : -1}`;
}

/**
 * K vs K, K+minor vs K, and bishops of the same colour. Deliberately not the
 * wider "cannot possibly mate" set: two knights against a bare king is a draw
 * in practice but not by rule, and the rule is what this is implementing.
 */
function insufficientMaterial(pos: Position): boolean {
  let bishops = 0;
  let knights = 0;
  let bishopSquare = -1;
  const minors = [0, 0];

  for (let sq = 0; sq < 128; sq++) {
    if (sq & 0x88) {
      sq += 7;
      continue;
    }
    const piece = pos.board[sq];
    if (piece === EMPTY) continue;
    const type = pieceType(piece);
    if (type === KING) continue;
    if (type === PAWN || type === ROOK || type === QUEEN) return false;
    minors[pieceColor(piece)]++;
    if (type === BISHOP) {
      bishops++;
      // Same-colour bishops share the parity of rank + file.
      const parity = ((sq >> 4) + (sq & 7)) & 1;
      if (bishopSquare < 0) bishopSquare = parity;
      else if (bishopSquare !== parity) return false;
    } else {
      knights++;
    }
  }

  const total = minors[WHITE] + minors[BLACK];
  if (total === 0) return true; // bare kings
  if (total === 1) return true; // K+B or K+N against a bare king
  // The only two-minor draw by rule: one bishop each, on the same colour.
  return total === 2 && bishops === 2 && knights === 0 && minors[WHITE] === 1;
}

function seatToMove(state: ChessState): PlayerIndex {
  const black = state.whiteSeat === 0 ? 1 : 0;
  return state.side === "w" ? state.whiteSeat : black;
}

export function seatOfColor(state: ChessState, color: Color): PlayerIndex {
  return color === WHITE ? state.whiteSeat : state.whiteSeat === 0 ? 1 : 0;
}

/**
 * Builds the state that follows a move, and settles whether the game is over.
 *
 * Order matters and is the FIDE one: a position with no legal moves is mate or
 * stalemate even if the fifty-move count has just run out, and a mating move is
 * a win even if it repeats a position for the third time.
 */
function stateAfter(
  pos: Position,
  previous: ChessState,
  lastMove: { from: number; to: number } | null,
  san: string | null,
  irreversible: boolean
): ChessState {
  const legal = legalMoves(pos);
  const mover = seatOfColor(previous, previous.side === "w" ? WHITE : BLACK);
  const toMove = pos.stm;
  const check = inCheck(pos, toMove);
  const key = positionKey(pos, legal);
  const repetition = irreversible ? [key] : [...previous.repetition, key];

  let status: ChessStatus = "playing";
  let winner: PlayerIndex | null = null;

  if (legal.length === 0) {
    if (check) {
      status = "checkmate";
      winner = mover;
    } else {
      status = "stalemate";
    }
  } else if (pos.halfmove >= 100) {
    status = "fifty-move";
  } else if (repetition.filter((k) => k === key).length >= 3) {
    status = "threefold";
  } else if (insufficientMaterial(pos)) {
    status = "insufficient";
  }

  return {
    board: boardString(pos),
    whiteSeat: previous.whiteSeat,
    side: toMove === WHITE ? "w" : "b",
    castling: castlingString(pos.castling),
    ep: pos.ep < 0 ? -1 : toIndex(pos.ep),
    halfmove: pos.halfmove,
    fullmove: pos.fullmove,
    repetition,
    lastMove,
    checkSquare: check ? toIndex(pos.kings[toMove]) : -1,
    san: san === null ? previous.san : [...previous.san, san],
    ply: previous.ply + 1,
    status,
    winner,
  };
}

/**
 * A state built straight from a FEN, with the game-over checks already run.
 *
 * `createInitial` is one call to this, and it is what the rules harness uses to
 * set up a mate or a bare-kings ending without having to play into it. There is
 * no history behind such a position, so the repetition list starts fresh.
 */
export function stateFromFen(fen: string, whiteSeat: PlayerIndex = 0): ChessState {
  const pos = parseFen(fen);
  const seed: ChessState = {
    board: "",
    whiteSeat,
    // The side that just moved — which is what decides who a checkmate belongs to.
    side: pos.stm === WHITE ? "b" : "w",
    castling: "-",
    ep: -1,
    halfmove: 0,
    fullmove: 1,
    repetition: [],
    lastMove: null,
    checkSquare: -1,
    san: [],
    ply: -1,
    status: "playing",
    winner: null,
  };
  return stateAfter(pos, seed, null, null, true);
}

/* ---- helpers for the board ----------------------------------------------- */

/**
 * Every legal move, in the board's own indexing, with the four promotion
 * choices collapsed into one entry — the Board asks which piece only once the
 * destination is picked.
 *
 * The server is still the authority; this only decides where the yellow dots
 * go. A board that got this wrong would draw a dot the server then refuses.
 */
export function legalMovesFor(state: ChessState): ChessLegalMove[] {
  if (state.status !== "playing") return [];
  const pos = toPosition(state);
  const seen = new Set<number>();
  const out: ChessLegalMove[] = [];
  for (const m of legalMoves(pos)) {
    const from = toIndex(moveFrom(m));
    const to = toIndex(moveTo(m));
    const id = from * 64 + to;
    if (seen.has(id)) continue;
    seen.add(id);
    out.push({ from, to, promotion: movePromo(m) !== 0 });
  }
  return out;
}

/* ---- the opponent -------------------------------------------------------- */

/**
 * The bot's move, or null when there is nothing to play.
 *
 * Depth and budget are parameters rather than constants so the harness can pit
 * this against a deeper search of the same evaluation, which is the only honest
 * way to say how strong it is.
 */
export function chooseMove(state: ChessState, depth?: number, budget?: number): ChessMove | null {
  if (state.status !== "playing") return null;

  // Repetition is history, not board, so the search has to be told which moves
  // would end the game in a draw. It scores those as exactly 0, which is what
  // makes it take a perpetual when it is losing and dodge one when it is winning.
  const counts = new Map<string, number>();
  for (const key of state.repetition) counts.set(key, (counts.get(key) ?? 0) + 1);

  const drawAfter = (after: Position): boolean => {
    const legal = legalMoves(after);
    if (legal.length === 0) return false; // mate or stalemate outranks any draw rule
    if (after.halfmove >= 100) return true;
    return (counts.get(positionKey(after, legal)) ?? 0) >= 2;
  };

  const { move } = search(toPosition(state), drawAfter, depth, budget);
  if (move === null) return null;

  const promo = movePromo(move);
  return {
    from: toIndex(moveFrom(move)),
    to: toIndex(moveTo(move)),
    ...(promo ? { promotion: PROMO_CHARS[promo] } : {}),
  };
}

/* ---- the game ------------------------------------------------------------ */

function isSquare(n: unknown): n is number {
  return Number.isInteger(n) && (n as number) >= 0 && (n as number) < 64;
}

export const chess: GameDef<ChessState, ChessMove, ChessState> = {
  id: "chess",
  name: "Chess",
  tagline: "The old game, properly",
  blurb:
    "Every rule is here — castling, en passant, promotion, stalemate, the fifty-move draw. Mate the other king, or run out of ways to try.",
  estMinutes: 20,

  // Whoever the platform hands the first move to plays White, which is what
  // "first move" means in chess. Alternating that between games in a room is
  // exactly the advantage-evening the platform is after.
  createInitial(firstPlayer): ChessState {
    return stateFromFen(START_FEN, firstPlayer);
  },

  currentPlayer(state) {
    return state.status === "playing" ? seatToMove(state) : null;
  },

  applyMove(state, player, move): MoveOutcome<ChessState> {
    if (state.status !== "playing") return { ok: false, error: "The game is over" };
    if (seatToMove(state) !== player) return { ok: false, error: "Not your turn" };
    if (!move || typeof move !== "object") return { ok: false, error: "Malformed move" };
    if (!isSquare(move.from) || !isSquare(move.to)) return { ok: false, error: "Off the board" };

    const pos = toPosition(state);
    const legal = legalMoves(pos);
    const from = toSq(move.from);
    const to = toSq(move.to);

    const candidates = legal.filter((m) => moveFrom(m) === from && moveTo(m) === to);
    if (candidates.length === 0) return { ok: false, error: "Illegal move" };

    let chosen: number;
    if (candidates.length === 1 && movePromo(candidates[0]) === 0) {
      if (move.promotion !== undefined) return { ok: false, error: "Nothing to promote here" };
      chosen = candidates[0];
    } else {
      const code = move.promotion ? PROMO_CODES[move.promotion] : undefined;
      if (code === undefined) return { ok: false, error: "Choose a piece to promote to" };
      const match = candidates.find((m) => movePromo(m) === code);
      if (match === undefined) return { ok: false, error: "Illegal move" };
      chosen = match;
    }

    // SAN wants the position it is played in, so it is read before the move.
    const san = sanOf(pos, chosen, legal);
    const castlingBefore = pos.castling;
    makeMove(pos, chosen);
    const irreversible = pos.halfmove === 0 || pos.castling !== castlingBefore;

    return {
      ok: true,
      state: stateAfter(pos, state, { from: move.from, to: move.to }, san, irreversible),
    };
  },

  /**
   * Never returns an illegal move: the search only ever considers moves it has
   * generated and verified, so whatever comes back has already been played on a
   * copy of this position.
   */
  bot(state) {
    return chooseMove(state);
  },

  result(state): GameResult {
    if (state.status === "playing") return { over: false };
    return { over: true, winner: state.winner };
  },

  // Chess hides nothing, so both seats get the same state — which is also what
  // tells the hot-seat shell not to put a "pass the device" cover screen up.
  view(state) {
    return state;
  },

  statusFor(state, viewer) {
    switch (state.status) {
      case "checkmate":
        return "Checkmate";
      case "stalemate":
        return "Stalemate — a draw";
      case "fifty-move":
        return "Draw — fifty moves without a capture or a pawn";
      case "threefold":
        return "Draw — the same position three times";
      case "insufficient":
        return "Draw — not enough left to mate with";
      default:
        if (state.checkSquare < 0) return null;
        return seatToMove(state) === viewer ? "Check — you must answer it" : "Check";
    }
  },
};
