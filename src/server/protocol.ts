import type { GameResult, PlayerMeta, Seat } from "@/games/types";

/** Wire format shared by the browser client and the socket server. */

export type ClientMessage =
  | { t: "join"; code: string; playerId: string; name: string }
  | { t: "move"; move: unknown }
  | { t: "rematch" }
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
  gameId: string;
  gameName: string;
  /** The receiving player's seat. */
  seat: Seat;
  players: (PlayerMeta | null)[];
  presence: boolean[];
  /** How many seats this room holds. */
  seatCount: number;
  /** Result of `game.view(state, seat)` — already stripped of hidden info. */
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
  wins: number[];
  draws: number;
  /** Player ids that have asked for a rematch. */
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
