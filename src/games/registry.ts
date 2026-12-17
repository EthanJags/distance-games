import { battleship } from "./battleship/engine";
import { chess } from "./chess/engine";
import { chessOdds } from "./chess/odds";
import { connect4 } from "./connect4/engine";
import { dotsAndBoxes } from "./dots/engine";
import { poker } from "./poker/engine";
import { REALTIME_LIST } from "./realtime";
import { realtimeServerGame } from "./realtime-server";
import type { GameDef } from "./types";

/**
 * The one place a new game gets registered on the server.
 * Order here is the order shown on the landing page.
 *
 * Realtime games are played peer-to-peer, so the server never sees a frame of
 * them. They still appear here: `realtimeServerGame` wraps each one in a trivial
 * state machine that records only the result, which is what lets rooms, the
 * scoreboard, rematch, and match history treat every game the same way.
 */
export const GAME_LIST: GameDef[] = [
  connect4 as GameDef,
  dotsAndBoxes as GameDef,
  battleship as GameDef,
  chess as GameDef,
  chessOdds as GameDef,
  poker as GameDef,
  ...REALTIME_LIST.map((game) => realtimeServerGame(game) as GameDef),
];

export const GAMES: Record<string, GameDef> = Object.fromEntries(
  GAME_LIST.map((g) => [g.id, g])
);

export type GameId = string;

export function getGame(id: string): GameDef | undefined {
  return GAMES[id];
}

export function isGameId(id: string): boolean {
  return id in GAMES;
}
