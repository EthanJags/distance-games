import type { ComponentType } from "react";

/**
 * A seat index, `0` to `playerCount - 1`.
 *
 * This was `0 | 1` while every game was a duel, and the narrow type did useful
 * work: it made a two-element tuple exhaustive. Games for three and four
 * players cost that, so seat counts are now checked at the edges — a room knows
 * its `seatCount`, and `seatsFor` says which counts a game will accept — rather
 * than by the type system counting to two on our behalf.
 */
export type PlayerIndex = number;
export type Seat = PlayerIndex;

/**
 * True when a game can fill a seat itself, which is what one-player mode needs.
 *
 * Realtime games are wrapped by `realtimeServerGame` before the shelf ever sees
 * them, and the wrapper cannot carry the bot itself — a realtime bot returns an
 * input per tick, a turn-based one returns a move — so it forwards this flag
 * instead. Checking only for the method would report every realtime game as
 * having no opponent.
 */
export function hasBot(game: AnyGameDef): boolean {
  if ((game as { solo?: boolean }).solo === true) return true;
  return typeof (game as { bot?: unknown }).bot === "function";
}

/** Player counts a game supports. Absent means the original two-player duel. */
export function seatsFor(game: AnyGameDef): readonly number[] {
  return game.seats ?? [2];
}

export function supportsSeats(game: AnyGameDef, count: number): boolean {
  return seatsFor(game).includes(count);
}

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
  /** Player counts this game supports. Omit for a two-player-only game. */
  seats?: readonly number[];
  /** Set by `realtimeServerGame` to forward a realtime engine's own bot. */
  solo?: boolean;

  /**
   * `firstPlayer` alternates between games in a room so the first-move
   * advantage evens out over a session. Engines must honour it.
   *
   * `gameIndex` counts matches already finished in this room. Engines that
   * need variety between rounds (realtime games seeding a world) use it;
   * turn-based engines simply take one parameter and ignore it.
   *
   * `playerCount` is how many seats the room holds. Two-player-only engines
   * ignore it; anything declaring `seats` must build a state for that many.
   */
  createInitial(firstPlayer: PlayerIndex, gameIndex: number, playerCount: number): S;
  /** Whose turn it is, or null when nobody can move (game over, or simultaneous setup). */
  currentPlayer(state: S): PlayerIndex | null;
  /** Must validate everything, including whether it's this player's turn. */
  applyMove(state: S, player: PlayerIndex, move: M): MoveOutcome<S>;
  /**
   * A move for a seat nobody is sitting in. Declaring this is what makes a game
   * playable alone.
   *
   * It only ever runs in the player's own browser, so it may be as expensive as
   * it likes and need not be pure — but it must always return a *legal* move or
   * null, because the shell feeds it straight to `applyMove` and a bot that
   * gets rejected is a game that stops.
   */
  bot?(state: S, seat: PlayerIndex): M | null;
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
  /** Player counts this game supports. Omit for a two-player-only game. */
  seats?: readonly number[];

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
  createWorld(seed: number, playerCount: number): W;
  emptyInput(): I;
  /**
   * Pure fixed-step integration. `inputs[seat]` is that seat's latest input,
   * and the array is as long as the match has seats.
   */
  step(world: W, inputs: readonly I[], dt: number): W;
  /**
   * The input a seat with nobody behind it would give. Declaring this is what
   * makes a game playable alone.
   *
   * Runs locally once per tick per bot seat and never crosses the wire, so it
   * may read the whole world — including what a human could not see. Keeping it
   * honest is a design choice, not something the platform enforces.
   */
  bot?(world: W, seat: Seat, tick: number): I;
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
  /**
   * Publish an input. Call freely; it's read once per tick.
   *
   * `seat` may be omitted online, where a browser only ever speaks for itself.
   * In hot-seat it must be passed, because one machine drives both seats.
   */
  setInput: (input: I, seat?: Seat) => void;
  /**
   * True when both seats are played on this one keyboard, with no opponent and
   * no network. A stage in hot-seat must bind a second set of keys and call
   * `setInput(input, 1)` for them; `net` is meaningless and should be hidden.
   */
  hotseat?: boolean;
  net: NetStatus;
  /** One entry per seat, indexed by seat. */
  players: readonly (PlayerMeta | null)[];
  presence: readonly boolean[];
  /** How many seats this match holds. `players.length` agrees with it. */
  playerCount: number;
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
  /** One entry per seat, indexed by seat. */
  players: readonly (PlayerMeta | null)[];
  /** Live connection state per seat. */
  presence: readonly boolean[];
  /** How many seats this match holds. `players.length` agrees with it. */
  playerCount: number;
  /** Send a move to the server. Fire-and-forget; a new `view` arrives on success. */
  sendMove: (move: unknown) => void;
  /** Server's rejection of the last move, if any. */
  error: string | null;
};

export type BoardComponent<V = unknown> = ComponentType<BoardProps<V>>;

/**
 * Seat 0 is red and seat 1 is blue in every game, so a player learns their
 * colour once and it never moves.
 *
 * Seats 2 and 3 spend the rest of the palette rather than inventing outside it.
 * That costs the rule that yellow is never a player — it is the affordance
 * colour in every duel — so a game seating three or more must carry hints and
 * highlights on paper and white instead, and must not put a yellow seat next to
 * a yellow legal-move ghost.
 */
const SEAT_COLORS = ["var(--p0)", "var(--p1)", "var(--accent)", "var(--ink)"] as const;
const SEAT_COLORS_SOFT = [
  "var(--p0-soft)",
  "var(--p1-soft)",
  "var(--accent-soft)",
  "var(--faint)",
] as const;

export function seatColor(seat: Seat): string {
  return SEAT_COLORS[seat] ?? SEAT_COLORS[0];
}

export function seatColorSoft(seat: Seat): string {
  return SEAT_COLORS_SOFT[seat] ?? SEAT_COLORS_SOFT[0];
}

/** Only meaningful in a duel; `nextSeat` is the N-player generalisation. */
export function otherSeat(seat: Seat): Seat {
  return seat === 0 ? 1 : 0;
}

export function nextSeat(seat: Seat, playerCount: number): Seat {
  return (seat + 1) % playerCount;
}
