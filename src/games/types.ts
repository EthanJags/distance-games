import type { ComponentType } from "react";

export type PlayerIndex = 0 | 1;
export type Seat = PlayerIndex;

/** `winner: null` with `over: true` means a draw. */
export type GameResult = { over: false } | { over: true; winner: PlayerIndex | null };

export type MoveOutcome<S> = { ok: true; state: S } | { ok: false; error: string };

/**
 * A game is a pure state machine. The server owns authoritative state and never
 * trusts a client. `view` is what makes hidden-information games safe: each
 * player is only ever sent their own projection, never the raw state.
 *
 * To add a game, create `src/games/<id>/engine.ts` exporting one of these plus
 * `src/games/<id>/Board.tsx`, then register both. See src/games/README.md.
 */
export interface GameDef<S = unknown, M = unknown, V = unknown> {
  id: string;
  name: string;
  /** Three-to-five words, shown on the game card. */
  tagline: string;
  /** One or two sentences explaining how it's played. */
  blurb: string;
  /** Rough minutes per game, shown on the landing page. */
  estMinutes: number;

  /**
   * `firstPlayer` alternates between games in a room so the first-move
   * advantage evens out over a session. Engines must honour it.
   */
  createInitial(firstPlayer: PlayerIndex): S;
  /** Whose turn it is, or null when nobody can move (game over, or simultaneous setup). */
  currentPlayer(state: S): PlayerIndex | null;
  /** Must validate everything, including whether it's this player's turn. */
  applyMove(state: S, player: PlayerIndex, move: M): MoveOutcome<S>;
  result(state: S): GameResult;
  /** Projection for one viewer. Must strip anything they shouldn't see. */
  view(state: S, viewer: PlayerIndex): V;
  /**
   * Optional one-line status shown above the board, e.g. "Waiting for both fleets".
   * Falls back to generic turn text when omitted.
   */
  statusFor?(state: S, viewer: PlayerIndex): string | null;
}

export type PlayerMeta = { id: string; name: string };

/**
 * The contract every Board component implements. A board is presentation plus
 * input: it renders `view` and calls `sendMove`. It never computes outcomes —
 * the server already did that.
 */
export type BoardProps<V = unknown> = {
  /** Result of `game.view(state, seat)` for this player. */
  view: V;
  /** Which seat this browser sits in. Seat 0 is amber, seat 1 is cyan. */
  seat: Seat;
  /** True when this player may act right now. */
  isMyTurn: boolean;
  result: GameResult;
  players: [PlayerMeta | null, PlayerMeta | null];
  /** Live connection state per seat. */
  presence: [boolean, boolean];
  /** Send a move to the server. Fire-and-forget; a new `view` arrives on success. */
  sendMove: (move: unknown) => void;
  /** Server's rejection of the last move, if any. */
  error: string | null;
};

export type BoardComponent<V = unknown> = ComponentType<BoardProps<V>>;

/** Seat 0 is always amber, seat 1 is always cyan, in every game. */
export function seatColor(seat: Seat): string {
  return seat === 0 ? "var(--p0)" : "var(--p1)";
}

export function seatColorSoft(seat: Seat): string {
  return seat === 0 ? "var(--p0-soft)" : "var(--p1-soft)";
}

export function otherSeat(seat: Seat): Seat {
  return seat === 0 ? 1 : 0;
}
