import { platformer } from "./platformer/engine";
import { pong } from "./pong/engine";
import { racing } from "./racing/engine";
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
];

export const REALTIME_GAMES: Record<string, RealtimeGameDef> = Object.fromEntries(
  REALTIME_LIST.map((g) => [g.id, g])
);

export function getRealtimeGame(id: string): RealtimeGameDef | undefined {
  return REALTIME_GAMES[id];
}
