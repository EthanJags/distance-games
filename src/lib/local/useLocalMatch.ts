"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { GameResult, NetStatus, RealtimeGameDef, Seat } from "@/games/types";

/**
 * Hot-seat netcode, which is to say none at all.
 *
 * Online, seat 0 hosts and seat 1 predicts, and the interesting problems are
 * snapshots and reconciliation. Here both seats sit at one keyboard, so there
 * is exactly one world and it is authoritative by construction — no peer, no
 * prediction, no drift. What survives from `useRealtimeMatch` is the part that
 * matters to the feel: the same fixed-timestep accumulator, so a game plays
 * identically whether or not anyone is on the other end of a wire.
 */

/** Never advance more than this in one frame, or a tab-switch explodes the sim. */
const MAX_FRAME_SECONDS = 0.25;

export type LocalMatch<W, I> = {
  worldRef: { readonly current: W };
  setInput: (input: I, seat?: Seat) => void;
  result: GameResult;
  /** Discards the world and starts again, alternating who moves first. */
  playAgain: () => void;
  round: number;
};

export function useLocalMatch<W, I>(
  game: RealtimeGameDef<W, I>,
  seed: number,
  playerCount = 2,
  /** Seats with nobody behind them. The engine's own `bot` drives these. */
  botSeats: readonly Seat[] = []
): LocalMatch<W, I> {
  const [round, setRound] = useState(0);
  const [result, setResult] = useState<GameResult>({ over: false });

  // A rematch must not replay the same match, so the seed moves with the round.
  // Derived rather than random for the same reason the server derives it: the
  // world has to be reproducible from a number you can write down.
  const roundSeed = (seed + round * 2654435761) >>> 0;

  const worldRef = useRef<W>(game.createWorld(roundSeed, playerCount));
  const inputsRef = useRef<I[]>(
    Array.from({ length: playerCount }, () => game.emptyInput())
  );

  // Read through refs so the animation loop never restarts on a prop change.
  const gameRef = useRef(game);
  useEffect(() => {
    gameRef.current = game;
  }, [game]);

  const setInput = useCallback((input: I, seat: Seat = 0) => {
    inputsRef.current[seat] = input;
  }, []);

  useEffect(() => {
    // The world is rebuilt here rather than in an effect of its own, so that a
    // new round resets the simulation and (re)starts the loop in one step and
    // there is never a frame drawn against a stale world.
    const fresh = gameRef.current;
    worldRef.current = fresh.createWorld(roundSeed, playerCount);
    inputsRef.current = Array.from({ length: playerCount }, () => fresh.emptyInput());

    // Frozen for the life of the loop: a bot seat becoming human mid-match is
    // not a thing, and reading it through a dep would restart the simulation.
    const bots = [...botSeats];

    let frame = 0;
    let last = performance.now();
    let accumulator = 0;
    let simTick = 0;
    // Latched locally as well as in state: React state lands a frame later, and
    // the loop must stop stepping a finished world on the very next tick.
    let finished = false;

    const tick = (now: number) => {
      frame = requestAnimationFrame(tick);
      const def = gameRef.current;

      const elapsed = Math.min((now - last) / 1000, MAX_FRAME_SECONDS);
      last = now;
      if (finished) return;

      accumulator += elapsed;
      let steps = 0;
      while (accumulator >= def.dt && steps < 8) {
        // Bots decide per tick, not per frame, so a slow device does not make
        // them think less often than the world moves.
        if (def.bot) {
          for (const seat of bots) {
            inputsRef.current[seat] = def.bot(worldRef.current, seat, simTick);
          }
        }
        worldRef.current = def.step(worldRef.current, inputsRef.current, def.dt);
        accumulator -= def.dt;
        steps++;
        simTick++;
      }
      // Badly behind (backgrounded tab, slow device): drop the debt rather
      // than spiral trying to catch up.
      if (accumulator > def.dt * 8) accumulator = 0;

      const outcome = def.result(worldRef.current);
      if (outcome.over) {
        finished = true;
        setResult(outcome);
      }
    };

    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [roundSeed, playerCount, botSeats]);

  const playAgain = useCallback(() => {
    setRound((r) => r + 1);
    setResult({ over: false });
  }, []);

  return useMemo(
    () => ({
      worldRef: worldRef as { readonly current: W },
      setInput,
      result,
      playAgain,
      round,
    }),
    [setInput, result, playAgain, round]
  );
}

/** Hot-seat has no wire, but stages take a `net`; this is the honest answer. */
export const LOCAL_NET: NetStatus = { mode: "p2p", rttMs: 0 };
