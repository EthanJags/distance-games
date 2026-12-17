"use client";

import dynamic from "next/dynamic";
import type { ComponentType } from "react";
import type { BoardProps } from "./types";

/**
 * The one place a new game gets registered on the client.
 * Boards load on demand so adding a twelfth game doesn't grow the landing bundle.
 */

/**
 * Boards are heterogeneous — each one is typed against its own view — so the
 * registry erases the view type. The room shell hands each board the matching
 * view for its game id, which the registry itself can't express.
 */
export type AnyBoard = ComponentType<BoardProps<never>>;

const board = (loader: () => Promise<{ default: ComponentType<never> }>): AnyBoard =>
  dynamic(loader as never, { loading: () => null }) as unknown as AnyBoard;

export const BOARDS: Record<string, AnyBoard> = {
  connect4: board(() => import("./connect4/Board") as never),
  dots: board(() => import("./dots/Board") as never),
  battleship: board(() => import("./battleship/Board") as never),
  chess: board(() => import("./chess/Board") as never),
  "chess-odds": board(() => import("./chess/OddsBoard") as never),
  poker: board(() => import("./poker/Board") as never),
};

export function getBoard(gameId: string): AnyBoard | undefined {
  return BOARDS[gameId];
}
