"use client";

import dynamic from "next/dynamic";
import type { ComponentType } from "react";
import type { StageProps } from "./types";

/**
 * Client registry for realtime games — the counterpart to `boards.ts`.
 * One line per realtime game; stages load on demand.
 */

export type AnyStage = ComponentType<StageProps<never, never>>;

const stage = (loader: () => Promise<{ default: ComponentType<never> }>): AnyStage =>
  dynamic(loader as never, { loading: () => null }) as unknown as AnyStage;

export const STAGES: Record<string, AnyStage> = {
  pong: stage(() => import("./pong/Stage") as never),
  racing: stage(() => import("./racing/Stage") as never),
  platformer: stage(() => import("./platformer/Stage") as never),
  tanks: stage(() => import("./tanks/Stage") as never),
  spacewar: stage(() => import("./spacewar/Stage") as never),
  missiles: stage(() => import("./missiles/Stage") as never),
  snake: stage(() => import("./snake/Stage") as never),
  volley: stage(() => import("./volley/Stage") as never),
  bomber: stage(() => import("./bomber/Stage") as never),
  soccer: stage(() => import("./soccer/Stage") as never),
};

export function getStage(gameId: string): AnyStage | undefined {
  return STAGES[gameId];
}
