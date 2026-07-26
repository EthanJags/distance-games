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
  /** Optional; absence means turn-based. Realtime games declare `"realtime"`. */
  kind?: "turn";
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
   *
   * `gameIndex` counts matches already finished in this room. Engines that
   * need variety between rounds (realtime games seeding a world) use it;
   * turn-based engines simply take one parameter and ignore it.
   */
  createInitial(firstPlayer: PlayerIndex, gameIndex: number): S;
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

/* ------------------------------------------------------------------ *
 * Realtime games
 *
 * Turn-based games above are server-authoritative: every move is a
 * round trip. That model can't carry a game running at 60fps — the
 * per-tick traffic would be thousands of Redis publishes per match and
 * would feel terrible besides.
 *
 * So realtime games run peer-to-peer over a WebRTC data channel, with
 * the WebSocket used only to exchange a handful of signalling messages.
 * Seat 0 hosts: it owns the simulation. Seat 1 runs the same pure
 * `step` locally to predict between the host's snapshots.
 *
 * The trade is explicit: the host could cheat, in a way a Connect Four
 * player cannot. These are games you play with someone you invited, so
 * that's an acceptable price for input latency that feels local.
 * ------------------------------------------------------------------ */

export type RealtimeGameDef<W = unknown, I = unknown> = {
  kind: "realtime";
  id: string;
  name: string;
  tagline: string;
  blurb: string;
  estMinutes: number;

  /** Fixed simulation step, in seconds. Both peers must agree exactly. */
  dt: number;
  /** Logical play-field size. The stage scales this to fit its container. */
  width: number;
  height: number;

  /**
   * Must be pure and deterministic — no `Math.random()`, no `Date.now()`.
   * Both peers run this same function, so any nondeterminism shows up as
   * the two screens disagreeing. Use `seed` for anything random.
   */
  createWorld(seed: number): W;
  emptyInput(): I;
  /** Pure fixed-step integration. `inputs[seat]` is that seat's latest input. */
  step(world: W, inputs: [I, I], dt: number): W;
  result(world: W): GameResult;

  /**
   * Optional. Blend a locally-predicted world toward the host's authoritative
   * one. Without this the guest hard-snaps on every snapshot, which rubber-bands
   * whatever the guest controls. Smooth the viewer's own entity here.
   */
  reconcile?(predicted: W, authoritative: W, viewer: Seat): W;
  statusFor?(world: W, viewer: Seat): string | null;
};

/** Either flavour of game. `kind` discriminates them. */
export type AnyGameDef = GameDef | RealtimeGameDef;

export function isRealtime(game: AnyGameDef): game is RealtimeGameDef {
  return (game as RealtimeGameDef).kind === "realtime";
}

export type NetMode = "connecting" | "p2p" | "relay" | "failed";

export type NetStatus = {
  mode: NetMode;
  /** Round-trip to the peer in ms, once measured. */
  rttMs: number | null;
};

/**
 * The contract every realtime Stage implements. A stage draws `world` and
 * reports this browser's input. It never steps the simulation — the match
 * hook does that, so every game shares one netcode implementation.
 */
export type StageProps<W = unknown, I = unknown> = {
  /**
   * The live world — the host's simulation, or the guest's prediction of it.
   *
   * This is a ref, not a value, because it changes 60 times a second and
   * re-rendering React at that rate would be wasteful. Read `worldRef.current`
   * inside your own `requestAnimationFrame` loop and draw to a canvas.
   */
  worldRef: { readonly current: W };
  seat: Seat;
  isHost: boolean;
  /** Publish this browser's input. Call freely; it's read once per tick. */
  setInput: (input: I) => void;
  net: NetStatus;
  players: [PlayerMeta | null, PlayerMeta | null];
  presence: [boolean, boolean];
  result: GameResult;
};

export type StageComponent<W = unknown, I = unknown> = ComponentType<StageProps<W, I>>;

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
