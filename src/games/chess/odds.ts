import type { GameDef, GameResult, MoveOutcome, PlayerIndex } from "../types";
import { chess, START_FEN, stateFromFen, type ChessMove, type ChessState } from "./engine";

/**
 * Odds chess: the old way of giving a weaker player a game.
 *
 * Before the first move, either player decides who plays short and what they
 * give up — the f-pawn, the queen's knight, the queen's rook, or the queen.
 * From there it is ordinary chess, played by the same engine, so every rule
 * (castling included: a missing rook takes its castling right with it) is the
 * one plain chess already enforces.
 *
 * It is its own game rather than a switch on Chess, so plain chess keeps
 * starting the instant it is picked.
 */

export type OddsPiece = "p" | "n" | "r" | "q";

export const ODDS_PIECES: { piece: OddsPiece; label: string; square: string }[] = [
  { piece: "p", label: "Pawn", square: "f-pawn" },
  { piece: "n", label: "Knight", square: "queen's knight" },
  { piece: "r", label: "Rook", square: "queen's rook" },
  { piece: "q", label: "Queen", square: "queen" },
];

/** Board indices in FEN order (0 = a8, 63 = h1), for White then Black. */
const SQUARES: Record<OddsPiece, [number, number]> = {
  p: [53, 13], // f2, f7
  n: [57, 1], // b1, b8
  r: [56, 0], // a1, a8
  q: [59, 3], // d1, d8
};

export type Odds = { giver: PlayerIndex; piece: OddsPiece };

export type OddsState =
  | { phase: "setup"; whiteSeat: PlayerIndex }
  | { phase: "play"; odds: Odds; game: ChessState };

export type OddsMove = { type: "odds"; giver: PlayerIndex; piece: OddsPiece } | ChessMove;

/** The starting position with `odds.piece` taken off the giver's side. */
export function oddsFen(whiteSeat: PlayerIndex, odds: Odds): string {
  const giverIsWhite = odds.giver === whiteSeat;
  const [whiteSq, blackSq] = SQUARES[odds.piece];
  const square = giverIsWhite ? whiteSq : blackSq;

  const [placement, , castling] = START_FEN.split(" ");
  // Expand the placement into 64 cells, clear one, and pack it back up.
  const cells = placement
    .split("/")
    .flatMap((row) => [...row].flatMap((ch) => (/\d/.test(ch) ? Array(Number(ch)).fill(".") : [ch])));
  cells[square] = ".";
  const rows: string[] = [];
  for (let r = 0; r < 8; r++) {
    let row = "";
    let run = 0;
    for (const ch of cells.slice(r * 8, r * 8 + 8)) {
      if (ch === ".") run++;
      else {
        if (run) row += run;
        run = 0;
        row += ch;
      }
    }
    if (run) row += run;
    rows.push(row);
  }

  // No queen's rook, no queenside castling.
  let rights = castling;
  if (odds.piece === "r") rights = rights.replace(giverIsWhite ? "Q" : "q", "");
  return `${rows.join("/")} w ${rights || "-"} - 0 1`;
}

function isPiece(p: unknown): p is OddsPiece {
  return p === "p" || p === "n" || p === "r" || p === "q";
}

export const chessOdds: GameDef<OddsState, OddsMove, OddsState> = {
  id: "chess-odds",
  name: "Odds Chess",
  tagline: "Give a piece, even it up",
  blurb:
    "Chess with a handicap. Before the first move, decide who plays short — a pawn, a knight, a rook or the queen — and play it out.",
  estMinutes: 20,

  createInitial(firstPlayer): OddsState {
    // As in Chess, whoever the platform hands the first move to plays White.
    return { phase: "setup", whiteSeat: firstPlayer };
  },

  // Nobody holds the turn while the odds are being chosen: either player may set them.
  currentPlayer(state) {
    return state.phase === "setup" ? null : chess.currentPlayer(state.game);
  },

  applyMove(state, player, move): MoveOutcome<OddsState> {
    if (state.phase === "setup") {
      if (!move || typeof move !== "object" || !("type" in move) || move.type !== "odds") {
        return { ok: false, error: "Choose the odds first" };
      }
      if (player !== 0 && player !== 1) return { ok: false, error: "Only the players set the odds" };
      if ((move.giver !== 0 && move.giver !== 1) || !isPiece(move.piece)) {
        return { ok: false, error: "Those odds don't exist" };
      }
      const odds: Odds = { giver: move.giver, piece: move.piece };
      return {
        ok: true,
        state: { phase: "play", odds, game: stateFromFen(oddsFen(state.whiteSeat, odds), state.whiteSeat) },
      };
    }
    if (move && typeof move === "object" && "type" in move) {
      return { ok: false, error: "The odds are already set" };
    }
    const outcome = chess.applyMove(state.game, player, move as ChessMove);
    if (!outcome.ok) return outcome;
    return { ok: true, state: { ...state, game: outcome.state } };
  },

  /**
   * In setup a bot simply offers knight odds itself — the handicap people
   * usually want against a machine. Normally the human picks before it is
   * ever asked.
   */
  bot(state, seat) {
    if (state.phase === "setup") return { type: "odds", giver: seat, piece: "n" };
    return chess.bot!(state.game, seat);
  },

  result(state): GameResult {
    return state.phase === "setup" ? { over: false } : chess.result(state.game);
  },

  // Nothing is hidden in chess, odds or not.
  view(state) {
    return state;
  },

  statusFor(state, viewer) {
    if (state.phase === "setup") return "Choose who plays short, and what they give up";
    return chess.statusFor!(state.game, viewer);
  },
};
