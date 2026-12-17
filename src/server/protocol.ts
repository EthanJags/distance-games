import type { GameResult, PlayerMeta, Seat } from "@/games/types";

/** Wire format shared by the browser client and the socket server. */

export type ClientMessage =
  | { t: "join"; code: string; playerId: string; name: string }
  | { t: "move"; move: unknown }
  | { t: "rematch" }
  /** Start this game with everyone here. Only while choosing, or once a game is over. */
  | { t: "pick"; gameId: string }
  /** Leave the current game and go back to choosing. Abandons a game in progress. */
  | { t: "choose" }
  | { t: "ping" }
  /**
   * Opaque payload relayed to the other seat, untouched. Realtime games use
   * this to exchange WebRTC offers, answers, and ICE candidates — and, if the
   * peer connection can't be established, as a slower fallback channel for the
   * game itself.
   */
  | { t: "signal"; data: unknown };

export type RoomSnapshot = {
  code: string;
  /** The game being played, or null while the session is choosing. */
  gameId: string | null;
  gameName: string | null;
  /** A game that will start by itself once `seats` people are here. */
  queued: { gameId: string; gameName: string; seats: number } | null;
  /** The receiving player's session seat. */
  seat: Seat;
  /** Everyone in the session, by session seat. Length is the session's capacity. */
  members: (PlayerMeta | null)[];
  /** Live connection state per session seat. */
  memberPresence: boolean[];
  /**
   * False when the receiver arrived after the current game was dealt: they
   * watch this one and are dealt into the next. Always true while choosing.
   */
  playing: boolean;
  /**
   * The current game's seats — the first `seatCount` members. Empty while
   * choosing. Boards and stages are handed these, never `members`.
   */
  players: (PlayerMeta | null)[];
  presence: boolean[];
  /** How many seats the current game holds. 0 while choosing. */
  seatCount: number;
  /**
   * Result of `game.view(state, seat)` — already stripped of hidden info. Null
   * while choosing, and for someone watching, who would otherwise be handed a
   * seat's private view.
   */
  view: unknown;
  isMyTurn: boolean;
  /**
   * Seat that may move, or null when nobody can — a game may be over, or in a
   * simultaneous phase like Battleship's setup. Don't infer this from
   * `isMyTurn`; "not my turn" doesn't mean "their turn".
   */
  turnSeat: Seat | null;
  result: GameResult;
  /** Game-supplied status line, if the game provides one. */
  status: string | null;
  /** Games won, by session seat, across every game this session has played. */
  wins: number[];
  draws: number;
  /** Player ids that have asked to play the same game again. */
  rematchVotes: string[];
  version: number;
};

export type ServerMessage =
  | { t: "snapshot"; room: RoomSnapshot }
  | { t: "error"; message: string; fatal?: boolean }
  | { t: "pong" }
  | { t: "signal"; from: Seat; data: unknown };

/** Wire form of a relayed signal, as it travels through the store's pub/sub. */
export type SignalEnvelope = { from: Seat; data: unknown };

export const HEARTBEAT_MS = 8000;

export function parseClientMessage(raw: string): ClientMessage | null {
  try {
    const msg = JSON.parse(raw) as ClientMessage;
    if (!msg || typeof msg !== "object" || typeof msg.t !== "string") return null;
    return msg;
  } catch {
    return null;
  }
}
