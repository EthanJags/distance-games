import { battleship } from "./battleship/engine";
import { connect4 } from "./connect4/engine";
import { dotsAndBoxes } from "./dots/engine";
import type { GameDef } from "./types";

/**
 * The one place a new game gets registered on the server.
 * Order here is the order shown on the landing page.
 */
export const GAME_LIST: GameDef[] = [
  connect4 as GameDef,
  dotsAndBoxes as GameDef,
  battleship as GameDef,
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
