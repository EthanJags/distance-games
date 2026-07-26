import type { GameResult, PlayerMeta, Seat } from "@/games/types";

/** Wire format shared by the browser client and the socket server. */

export type ClientMessage =
  | { t: "join"; code: string; playerId: string; name: string }
  | { t: "move"; move: unknown }
  | { t: "rematch" }
  | { t: "ping" };

export type RoomSnapshot = {
  code: string;
  gameId: string;
  gameName: string;
  /** The receiving player's seat. */
  seat: Seat;
  players: [PlayerMeta | null, PlayerMeta | null];
  presence: [boolean, boolean];
  /** Result of `game.view(state, seat)` — already stripped of hidden info. */
  view: unknown;
  isMyTurn: boolean;
  result: GameResult;
  /** Game-supplied status line, if the game provides one. */
  status: string | null;
  wins: [number, number];
  draws: number;
  /** Player ids that have asked for a rematch. */
  rematchVotes: string[];
  version: number;
};

export type ServerMessage =
  | { t: "snapshot"; room: RoomSnapshot }
  | { t: "error"; message: string; fatal?: boolean }
  | { t: "pong" };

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
