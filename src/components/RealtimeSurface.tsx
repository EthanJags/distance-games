"use client";

import { createElement, useCallback, useMemo } from "react";
import { Panel } from "@/components/ui";
import { getStage } from "@/games/stages";
import type { RealtimeRecord } from "@/games/realtime-server";
import type { RealtimeGameDef, Seat, StageProps } from "@/games/types";
import { useRealtimeMatch } from "@/lib/realtime/useRealtimeMatch";

/**
 * Hosts one realtime match: wires the shared netcode to the game's own stage.
 * Everything game-specific lives in the stage; everything network-specific
 * lives in `useRealtimeMatch`.
 */
export function RealtimeSurface({
  game,
  record,
  seat,
  players,
  presence,
  result,
  sendMove,
  sendSignal,
  onSignal,
}: {
  game: RealtimeGameDef;
  record: RealtimeRecord;
  seat: Seat;
  players: StageProps["players"];
  presence: [boolean, boolean];
  result: StageProps["result"];
  sendMove: (move: unknown) => void;
  sendSignal: (data: unknown) => void;
  onSignal: (handler: (from: Seat, data: unknown) => void) => () => void;
}) {
  const opponentPresent = presence[0] && presence[1];

  const reportResult = useCallback(
    (winner: Seat | null) => {
      sendMove({ type: "result", winner });
    },
    [sendMove]
  );

  const options = useMemo(
    () => ({
      seat,
      opponentPresent,
      seed: record.seed,
      round: record.round,
      over: result.over,
      sendSignal,
      onSignal,
      reportResult,
    }),
    [seat, opponentPresent, record.seed, record.round, result.over, sendSignal, onSignal, reportResult]
  );

  const { worldRef, setInput, net, isHost } = useRealtimeMatch(game, options);

  // Looked up from a module-level map built once at import time, so the
  // component type is stable across renders and the canvas is never remounted.
  // Rendered via createElement rather than as `<Stage/>` so it's clear this is
  // a registry lookup, not a component defined here.
  const stage = getStage(game.id);
  if (!stage) {
    return (
      <Panel className="p-6 text-center text-sm text-[var(--muted)]">
        No stage is registered for “{game.id}”.
      </Panel>
    );
  }

  return createElement(stage, {
    worldRef: worldRef as never,
    seat,
    isHost,
    setInput: setInput as never,
    net,
    players,
    presence,
    result,
  });
}
