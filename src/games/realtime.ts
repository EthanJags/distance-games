import { bomber } from "./bomber/engine";
import { missiles } from "./missiles/engine";
import { platformer } from "./platformer/engine";
import { pong } from "./pong/engine";
import { racing } from "./racing/engine";
import { snake } from "./snake/engine";
import { soccer } from "./soccer/engine";
import { spacewar } from "./spacewar/engine";
import { tanks } from "./tanks/engine";
import { volley } from "./volley/engine";
import type { RealtimeGameDef } from "./types";

/**
 * The one place a realtime game's simulation gets registered.
 *
 * Engines are pure and tiny, and both peers need them, so they're imported
 * statically here and shared by the client. The heavier per-game renderers load
 * on demand — see `stages.ts`.
 */
export const REALTIME_LIST: RealtimeGameDef[] = [
  pong as RealtimeGameDef,
  racing as RealtimeGameDef,
  platformer as RealtimeGameDef,
  tanks as RealtimeGameDef,
  spacewar as RealtimeGameDef,
  missiles as RealtimeGameDef,
  snake as RealtimeGameDef,
  volley as RealtimeGameDef,
  bomber as RealtimeGameDef,
  soccer as RealtimeGameDef,
];

export const REALTIME_GAMES: Record<string, RealtimeGameDef> = Object.fromEntries(
  REALTIME_LIST.map((g) => [g.id, g])
);

export function getRealtimeGame(id: string): RealtimeGameDef | undefined {
  return REALTIME_GAMES[id];
}
