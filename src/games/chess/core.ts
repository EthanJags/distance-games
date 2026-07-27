/**
 * The rules of chess.
 *
 * This is the part that has to be exactly right, so it is kept away from the
 * `GameDef` and from React: a mutable 0x88 board with make/unmake, which is the
 * representation every engine converges on because the off-board test is one
 * bitwise AND. `engine.ts` converts the stored JSON state into one of these,
 * asks it a question, and converts back.
 *
 * Nothing here is exported to the wire — `ChessState` is plain data. Int8Array
 * and mutation live on this side of the line only.
 */

export const EMPTY = 0;
export const PAWN = 1;
export const KNIGHT = 2;
export const BISHOP = 3;
export const ROOK = 4;
export const QUEEN = 5;
export const KING = 6;

export const WHITE = 0;
export const BLACK = 1;
export type Color = 0 | 1;

/** Piece codes are `type | color << 3`, so black knight is 2 | 8 = 10. */
export const BLACK_BIT = 8;

export const CASTLE_WK = 1;
export const CASTLE_WQ = 2;
export const CASTLE_BK = 4;
export const CASTLE_BQ = 8;

export const FLAG_NORMAL = 0;
export const FLAG_DOUBLE = 1;
export const FLAG_EP = 2;
export const FLAG_CASTLE = 3;

/** 0x88 squares of the four home squares castling depends on. */
const E1 = 4;
const A1 = 0;
const H1 = 7;
const E8 = 116;
const A8 = 112;
const H8 = 119;

export function pieceType(piece: number): number {
  return piece & 7;
}

export function pieceColor(piece: number): Color {
  return ((piece >> 3) & 1) as Color;
}

export function makePiece(type: number, color: Color): number {
  return type | (color << 3);
}

const PIECE_TO_CHAR = [".", "P", "N", "B", "R", "Q", "K", ".", ".", "p", "n", "b", "r", "q", "k"];

const CHAR_TO_PIECE: Readonly<Record<string, number>> = {
  P: PAWN,
  N: KNIGHT,
  B: BISHOP,
  R: ROOK,
  Q: QUEEN,
  K: KING,
  p: PAWN | BLACK_BIT,
  n: KNIGHT | BLACK_BIT,
  b: BISHOP | BLACK_BIT,
  r: ROOK | BLACK_BIT,
  q: QUEEN | BLACK_BIT,
  k: KING | BLACK_BIT,
};

export function pieceChar(piece: number): string {
  return PIECE_TO_CHAR[piece] ?? ".";
}

export function charToPiece(ch: string): number {
  return CHAR_TO_PIECE[ch] ?? EMPTY;
}

/* ---- squares ------------------------------------------------------------- *
 *
 * Two indexings, and keeping them straight is most of the bookkeeping here.
 *
 *   0x88   `rank * 16 + file`, rank 0 = White's back rank. Internal only.
 *   64     reading order, index 0 = a8, 63 = h1 — FEN's order, and what the
 *          stored state and every move sent by a client use.
 */

export function toSq(index: number): number {
  return ((7 - (index >> 3)) << 4) | (index & 7);
}

export function toIndex(sq: number): number {
  return ((7 - (sq >> 4)) << 3) | (sq & 7);
}

/** True for the dark squares, in either indexing's sense of "dark". */
export function isDarkSquare(index: number): boolean {
  return (((index >> 3) + (index & 7)) & 1) === 1;
}

export const SQUARE_NAMES: readonly string[] = Array.from({ length: 64 }, (_, i) =>
  `${"abcdefgh"[i & 7]}${8 - (i >> 3)}`
);

/* ---- moves --------------------------------------------------------------- *
 *
 * Packed into one number so the search can hold thousands of them without
 * allocating: `from | to << 8 | promotion << 16 | flag << 19`.
 */

export function encodeMove(from: number, to: number, promo = 0, flag = FLAG_NORMAL): number {
  return from | (to << 8) | (promo << 16) | (flag << 19);
}

export function moveFrom(m: number): number {
  return m & 0xff;
}

export function moveTo(m: number): number {
  return (m >> 8) & 0xff;
}

export function movePromo(m: number): number {
  return (m >> 16) & 7;
}

export function moveFlag(m: number): number {
  return (m >> 19) & 7;
}

export function moveUci(m: number): string {
  const promo = movePromo(m);
  return (
    SQUARE_NAMES[toIndex(moveFrom(m))] +
    SQUARE_NAMES[toIndex(moveTo(m))] +
    (promo ? PIECE_TO_CHAR[promo | BLACK_BIT] : "")
  );
}

/* ---- position ------------------------------------------------------------ */

export type Position = {
  /** 128 entries; only the 64 with `!(sq & 0x88)` are real squares. */
  board: Int8Array;
  stm: Color;
  /** Bitmask of CASTLE_*. */
  castling: number;
  /** 0x88 square a pawn may be captured on, or -1. */
  ep: number;
  halfmove: number;
  fullmove: number;
  /** 0x88 square of each king, kept current by make/unmake. */
  kings: [number, number];
};

export function clonePosition(pos: Position): Position {
  return {
    board: pos.board.slice(),
    stm: pos.stm,
    castling: pos.castling,
    ep: pos.ep,
    halfmove: pos.halfmove,
    fullmove: pos.fullmove,
    kings: [pos.kings[0], pos.kings[1]],
  };
}

const KNIGHT_OFFSETS = [33, 31, 18, 14, -14, -18, -31, -33] as const;
const BISHOP_OFFSETS = [17, 15, -15, -17] as const;
const ROOK_OFFSETS = [16, 1, -1, -16] as const;
const KING_OFFSETS = [17, 16, 15, 1, -1, -15, -16, -17] as const;

/**
 * Rights survive a move only if neither end of it touched a king or rook home
 * square. Masking by both `from` and `to` is what makes a *captured* rook lose
 * its side's right without a special case for it.
 */
const CASTLE_MASK = (() => {
  const mask = new Int32Array(128).fill(15);
  mask[E1] = ~(CASTLE_WK | CASTLE_WQ) & 15;
  mask[H1] = ~CASTLE_WK & 15;
  mask[A1] = ~CASTLE_WQ & 15;
  mask[E8] = ~(CASTLE_BK | CASTLE_BQ) & 15;
  mask[H8] = ~CASTLE_BK & 15;
  mask[A8] = ~CASTLE_BQ & 15;
  return mask;
})();

/* ---- attacks ------------------------------------------------------------- */

/**
 * Is `sq` attacked by anything of colour `by`?
 *
 * Radiating outward from the target square rather than asking every enemy piece
 * where it can go: one call answers check, castling transit and pin questions
 * alike, and it is the hottest function in the file.
 */
export function attacked(board: Int8Array, sq: number, by: Color): boolean {
  const bit = by << 3;

  // Pawns: a white pawn attacking `sq` stands on sq-15 or sq-17.
  const pawn = PAWN | bit;
  const back = by === WHITE ? -1 : 1;
  let s = sq + back * 15;
  if (!(s & 0x88) && board[s] === pawn) return true;
  s = sq + back * 17;
  if (!(s & 0x88) && board[s] === pawn) return true;

  const knight = KNIGHT | bit;
  for (let i = 0; i < 8; i++) {
    s = sq + KNIGHT_OFFSETS[i];
    if (!(s & 0x88) && board[s] === knight) return true;
  }

  const king = KING | bit;
  for (let i = 0; i < 8; i++) {
    s = sq + KING_OFFSETS[i];
    if (!(s & 0x88) && board[s] === king) return true;
  }

  const bishop = BISHOP | bit;
  const queen = QUEEN | bit;
  for (let i = 0; i < 4; i++) {
    const off = BISHOP_OFFSETS[i];
    s = sq + off;
    while (!(s & 0x88)) {
      const p = board[s];
      if (p !== EMPTY) {
        if (p === bishop || p === queen) return true;
        break;
      }
      s += off;
    }
  }

  const rook = ROOK | bit;
  for (let i = 0; i < 4; i++) {
    const off = ROOK_OFFSETS[i];
    s = sq + off;
    while (!(s & 0x88)) {
      const p = board[s];
      if (p !== EMPTY) {
        if (p === rook || p === queen) return true;
        break;
      }
      s += off;
    }
  }

  return false;
}

export function inCheck(pos: Position, color: Color): boolean {
  return attacked(pos.board, pos.kings[color], (color ^ 1) as Color);
}

/* ---- move generation ----------------------------------------------------- */

const PROMOTIONS = [QUEEN, ROOK, BISHOP, KNIGHT] as const;

/**
 * Pseudo-legal moves for the side to move: everything the pieces can reach,
 * without asking whether the king is left hanging. `legalMoves` filters those
 * out by playing them, which is slower than computing pins but is the version
 * that cannot be subtly wrong.
 *
 * Castling is the exception — it is only generated when already legal, because
 * "may not pass through check" is not a property make/unmake can observe.
 */
export function generateMoves(pos: Position, out: number[], capturesOnly = false): void {
  const b = pos.board;
  const us = pos.stm;
  const them = (us ^ 1) as Color;
  const themBit = them << 3;

  for (let sq = 0; sq < 128; sq++) {
    if (sq & 0x88) {
      sq += 7;
      continue;
    }
    const piece = b[sq];
    if (piece === EMPTY || pieceColor(piece) !== us) continue;
    const type = piece & 7;

    if (type === PAWN) {
      const forward = us === WHITE ? 16 : -16;
      const startRank = us === WHITE ? 1 : 6;
      const promoRank = us === WHITE ? 6 : 1;
      const rank = sq >> 4;

      const one = sq + forward;
      if (b[one] === EMPTY) {
        if (rank === promoRank) {
          for (const promo of PROMOTIONS) out.push(encodeMove(sq, one, promo));
        } else if (!capturesOnly) {
          out.push(encodeMove(sq, one));
          const two = one + forward;
          if (rank === startRank && b[two] === EMPTY) {
            out.push(encodeMove(sq, two, 0, FLAG_DOUBLE));
          }
        }
      }

      for (const diag of [forward - 1, forward + 1]) {
        const to = sq + diag;
        if (to & 0x88) continue;
        const target = b[to];
        if (target !== EMPTY) {
          if (pieceColor(target) !== them) continue;
          if (rank === promoRank) {
            for (const promo of PROMOTIONS) out.push(encodeMove(sq, to, promo));
          } else {
            out.push(encodeMove(sq, to));
          }
        } else if (to === pos.ep) {
          out.push(encodeMove(sq, to, 0, FLAG_EP));
        }
      }
      continue;
    }

    if (type === KNIGHT || type === KING) {
      const offsets = type === KNIGHT ? KNIGHT_OFFSETS : KING_OFFSETS;
      for (let i = 0; i < 8; i++) {
        const to = sq + offsets[i];
        if (to & 0x88) continue;
        const target = b[to];
        if (target === EMPTY) {
          if (!capturesOnly) out.push(encodeMove(sq, to));
        } else if ((target & BLACK_BIT) === themBit) {
          out.push(encodeMove(sq, to));
        }
      }

      if (type === KING && !capturesOnly) {
        const rook = ROOK | (us << 3);
        if (us === WHITE && sq === E1) {
          if (
            pos.castling & CASTLE_WK &&
            b[H1] === rook &&
            b[5] === EMPTY &&
            b[6] === EMPTY &&
            !attacked(b, E1, BLACK) &&
            !attacked(b, 5, BLACK) &&
            !attacked(b, 6, BLACK)
          ) {
            out.push(encodeMove(E1, 6, 0, FLAG_CASTLE));
          }
          if (
            pos.castling & CASTLE_WQ &&
            b[A1] === rook &&
            b[3] === EMPTY &&
            b[2] === EMPTY &&
            b[1] === EMPTY &&
            !attacked(b, E1, BLACK) &&
            !attacked(b, 3, BLACK) &&
            !attacked(b, 2, BLACK)
          ) {
            out.push(encodeMove(E1, 2, 0, FLAG_CASTLE));
          }
        } else if (us === BLACK && sq === E8) {
          if (
            pos.castling & CASTLE_BK &&
            b[H8] === rook &&
            b[117] === EMPTY &&
            b[118] === EMPTY &&
            !attacked(b, E8, WHITE) &&
            !attacked(b, 117, WHITE) &&
            !attacked(b, 118, WHITE)
          ) {
            out.push(encodeMove(E8, 118, 0, FLAG_CASTLE));
          }
          if (
            pos.castling & CASTLE_BQ &&
            b[A8] === rook &&
            b[115] === EMPTY &&
            b[114] === EMPTY &&
            b[113] === EMPTY &&
            !attacked(b, E8, WHITE) &&
            !attacked(b, 115, WHITE) &&
            !attacked(b, 114, WHITE)
          ) {
            out.push(encodeMove(E8, 114, 0, FLAG_CASTLE));
          }
        }
      }
      continue;
    }

    const offsets =
      type === BISHOP ? BISHOP_OFFSETS : type === ROOK ? ROOK_OFFSETS : KING_OFFSETS;
    const count = type === QUEEN ? 8 : 4;
    for (let i = 0; i < count; i++) {
      const off = offsets[i];
      let to = sq + off;
      while (!(to & 0x88)) {
        const target = b[to];
        if (target === EMPTY) {
          if (!capturesOnly) out.push(encodeMove(sq, to));
        } else {
          if ((target & BLACK_BIT) === themBit) out.push(encodeMove(sq, to));
          break;
        }
        to += off;
      }
    }
  }
}

/* ---- make / unmake ------------------------------------------------------- */

/**
 * Everything needed to take a move back, packed into one number:
 * `captured | castling << 4 | (ep + 1) << 8 | halfmove << 16`.
 */
export type Undo = number;

export function makeMove(pos: Position, m: number): Undo {
  const b = pos.board;
  const from = moveFrom(m);
  const to = moveTo(m);
  const flag = moveFlag(m);
  const promo = movePromo(m);
  const piece = b[from];
  const us = pos.stm;
  const captured = b[to];

  const undo = (captured & 15) | (pos.castling << 4) | ((pos.ep + 1) << 8) | (pos.halfmove << 16);

  b[to] = promo ? makePiece(promo, us) : piece;
  b[from] = EMPTY;

  let reset = captured !== EMPTY;

  if (flag === FLAG_EP) {
    b[to + (us === WHITE ? -16 : 16)] = EMPTY;
    reset = true;
  } else if (flag === FLAG_CASTLE) {
    // The king has already moved two files; bring its rook to the far side.
    if (to > from) {
      b[to - 1] = b[to + 1];
      b[to + 1] = EMPTY;
    } else {
      b[to + 1] = b[to - 2];
      b[to - 2] = EMPTY;
    }
  }

  if ((piece & 7) === KING) pos.kings[us] = to;
  if ((piece & 7) === PAWN) reset = true;

  pos.castling &= CASTLE_MASK[from] & CASTLE_MASK[to];
  pos.ep = flag === FLAG_DOUBLE ? (from + to) >> 1 : -1;
  pos.halfmove = reset ? 0 : pos.halfmove + 1;
  if (us === BLACK) pos.fullmove++;
  pos.stm = (us ^ 1) as Color;

  return undo;
}

export function unmakeMove(pos: Position, m: number, undo: Undo): void {
  const b = pos.board;
  const from = moveFrom(m);
  const to = moveTo(m);
  const flag = moveFlag(m);
  const promo = movePromo(m);
  const them = pos.stm;
  const us = (them ^ 1) as Color;

  pos.stm = us;
  if (us === BLACK) pos.fullmove--;
  pos.castling = (undo >> 4) & 15;
  pos.ep = ((undo >> 8) & 0xff) - 1;
  pos.halfmove = (undo >> 16) & 0xff;

  const piece = promo ? makePiece(PAWN, us) : b[to];
  b[from] = piece;
  b[to] = undo & 15;

  if (flag === FLAG_EP) {
    b[to] = EMPTY;
    b[to + (us === WHITE ? -16 : 16)] = makePiece(PAWN, them);
  } else if (flag === FLAG_CASTLE) {
    if (to > from) {
      b[to + 1] = b[to - 1];
      b[to - 1] = EMPTY;
    } else {
      b[to - 2] = b[to + 1];
      b[to + 1] = EMPTY;
    }
  }

  if ((piece & 7) === KING) pos.kings[us] = from;
}

/** Pseudo-legal moves minus the ones that leave your own king attacked. */
export function legalMoves(pos: Position, capturesOnly = false): number[] {
  const pseudo: number[] = [];
  generateMoves(pos, pseudo, capturesOnly);
  const us = pos.stm;
  const them = (us ^ 1) as Color;
  const out: number[] = [];
  for (const m of pseudo) {
    const undo = makeMove(pos, m);
    if (!attacked(pos.board, pos.kings[us], them)) out.push(m);
    unmakeMove(pos, m, undo);
  }
  return out;
}

/* ---- FEN ----------------------------------------------------------------- */

/**
 * Parses a FEN. Used to seed the standard position, and by the perft harness,
 * which is the only reason the parser is thorough rather than trusting.
 */
export function parseFen(fen: string): Position {
  const parts = fen.trim().split(/\s+/);
  const [placement, side, rights = "-", ep = "-", half = "0", full = "1"] = parts;
  const board = new Int8Array(128);
  const kings: [number, number] = [-1, -1];

  let rank = 7;
  let file = 0;
  for (const ch of placement) {
    if (ch === "/") {
      rank--;
      file = 0;
      continue;
    }
    if (ch >= "1" && ch <= "8") {
      file += ch.charCodeAt(0) - 48;
      continue;
    }
    const piece = charToPiece(ch);
    if (piece === EMPTY) throw new Error(`Bad FEN piece "${ch}"`);
    const sq = rank * 16 + file;
    board[sq] = piece;
    if ((piece & 7) === KING) kings[pieceColor(piece)] = sq;
    file++;
  }
  if (kings[WHITE] < 0 || kings[BLACK] < 0) throw new Error("FEN is missing a king");

  let castling = 0;
  if (rights.includes("K")) castling |= CASTLE_WK;
  if (rights.includes("Q")) castling |= CASTLE_WQ;
  if (rights.includes("k")) castling |= CASTLE_BK;
  if (rights.includes("q")) castling |= CASTLE_BQ;

  return {
    board,
    stm: side === "b" ? BLACK : WHITE,
    castling,
    ep: ep === "-" ? -1 : (Number(ep[1]) - 1) * 16 + (ep.charCodeAt(0) - 97),
    halfmove: Number(half) || 0,
    fullmove: Number(full) || 1,
    kings,
  };
}

export function castlingString(rights: number): string {
  const s =
    (rights & CASTLE_WK ? "K" : "") +
    (rights & CASTLE_WQ ? "Q" : "") +
    (rights & CASTLE_BK ? "k" : "") +
    (rights & CASTLE_BQ ? "q" : "");
  return s || "-";
}

export function toFen(pos: Position): string {
  let placement = "";
  for (let rank = 7; rank >= 0; rank--) {
    let run = 0;
    for (let file = 0; file < 8; file++) {
      const piece = pos.board[rank * 16 + file];
      if (piece === EMPTY) {
        run++;
        continue;
      }
      if (run) {
        placement += run;
        run = 0;
      }
      placement += pieceChar(piece);
    }
    if (run) placement += run;
    if (rank > 0) placement += "/";
  }
  const ep = pos.ep < 0 ? "-" : SQUARE_NAMES[toIndex(pos.ep)];
  return `${placement} ${pos.stm === WHITE ? "w" : "b"} ${castlingString(pos.castling)} ${ep} ${pos.halfmove} ${pos.fullmove}`;
}

/* ---- notation ------------------------------------------------------------ */

/**
 * Standard algebraic notation for a move, given the full legal move list of the
 * position it is played in — disambiguation is a property of the list, not of
 * the move, so the caller has to have generated it anyway.
 */
export function sanOf(pos: Position, m: number, legal: readonly number[]): string {
  const from = moveFrom(m);
  const to = moveTo(m);
  const flag = moveFlag(m);
  const promo = movePromo(m);
  const piece = pos.board[from];
  const type = piece & 7;
  const captures = pos.board[to] !== EMPTY || flag === FLAG_EP;

  let san: string;
  if (flag === FLAG_CASTLE) {
    san = to > from ? "O-O" : "O-O-O";
  } else if (type === PAWN) {
    san = captures ? `${"abcdefgh"[from & 7]}x` : "";
    san += SQUARE_NAMES[toIndex(to)];
    if (promo) san += `=${PIECE_TO_CHAR[promo]}`;
  } else {
    let sameFile = false;
    let sameRank = false;
    let ambiguous = false;
    for (const other of legal) {
      if (other === m) continue;
      if (moveTo(other) !== to) continue;
      const otherFrom = moveFrom(other);
      if ((pos.board[otherFrom] & 7) !== type || otherFrom === from) continue;
      ambiguous = true;
      if ((otherFrom & 7) === (from & 7)) sameFile = true;
      if ((otherFrom >> 4) === (from >> 4)) sameRank = true;
    }
    let hint = "";
    if (ambiguous) {
      if (!sameFile) hint = "abcdefgh"[from & 7];
      else if (!sameRank) hint = String((from >> 4) + 1);
      else hint = SQUARE_NAMES[toIndex(from)];
    }
    san = PIECE_TO_CHAR[type] + hint + (captures ? "x" : "") + SQUARE_NAMES[toIndex(to)];
  }

  const undo = makeMove(pos, m);
  const them = pos.stm;
  if (attacked(pos.board, pos.kings[them], (them ^ 1) as Color)) {
    san += legalMoves(pos).length === 0 ? "#" : "+";
  }
  unmakeMove(pos, m, undo);
  return san;
}
