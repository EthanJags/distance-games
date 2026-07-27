"use client";

import { useCallback, useMemo, useState } from "react";
import type { GameDef, GameResult, PlayerIndex, Seat } from "@/games/types";

/**
 * Pass-and-play for turn-based games.
 *
 * The engine is the same one the server runs, unchanged — it is pure, so there
 * is nothing to port. What the room shell got from the network (whose turn it
 * is, what each player may see) is computed here instead.
 *
 * Two things make this more than `useState(engine)`:
 *
 * 1. **Hidden information.** `view` exists so a player is never sent what they
 *    shouldn't see, and on one screen that guarantee is easy to lose. Rather
 *    than tag each game, we ask the engine directly: if the two seats' views of
 *    the same state differ, the game hides something, and the device has to
 *    change hands behind a cover screen. Perfect-information games skip it and
 *    play straight through, which is what you want for Connect Four.
 *
 * 2. **Simultaneous phases.** Battleship's setup has both fleets placed before
 *    anyone moves, so `currentPlayer` is null and the engine cannot say whose
 *    go it is. There the active seat is held here and handed over manually.
 */

export type LocalTurns = {
  state: unknown;
  /** Whose go it is — from the engine when it knows, else the manual holder. */
  seat: Seat;
  view: unknown;
  result: GameResult;
  error: string | null;
  /** True while the cover screen is up and the board must stay hidden. */
  handingOver: boolean;
  /** True when nobody can move and the seats must swap by hand. */
  needsManualPass: boolean;
  sendMove: (move: unknown) => void;
  /** Dismisses the cover screen; the incoming player has the device. */
  takeSeat: () => void;
  passDevice: () => void;
  playAgain: () => void;
};

function nextSeat(seat: Seat, playerCount: number): Seat {
  return (seat + 1) % playerCount;
}

export function useLocalTurns(game: GameDef, playerCount = 2): LocalTurns {
  const [round, setRound] = useState(0);
  // First move alternates between games, exactly as a room does it.
  const firstPlayer = (round % playerCount) as PlayerIndex;
  const [state, setState] = useState<unknown>(() => game.createInitial(firstPlayer, round, playerCount));
  const [error, setError] = useState<string | null>(null);
  // Only consulted while the engine reports nobody to move.
  const [heldSeat, setHeldSeat] = useState<Seat>(firstPlayer);
  const [covered, setCovered] = useState(false);

  const engineSeat = game.currentPlayer(state);
  const seat: Seat = engineSeat ?? heldSeat;
  const result = game.result(state);

  /*
    Ask the engine whether it keeps secrets. Comparing the two projections of
    the current state is exact where a per-game flag would be a thing to forget:
    a game that starts open and later deals hidden cards is caught the moment it
    actually hides something.
  */
  const hidesInformation = useMemo(() => {
    try {
      const first = JSON.stringify(game.view(state, 0));
      return Array.from({ length: playerCount }, (_, i) => i)
        .slice(1)
        .some((i) => JSON.stringify(game.view(state, i)) !== first);
    } catch {
      // Unserialisable view: assume the worst and cover it.
      return true;
    }
  }, [game, state, playerCount]);

  const needsManualPass = engineSeat === null && !result.over;

  const sendMove = useCallback(
    (move: unknown) => {
      const outcome = game.applyMove(state, seat, move);
      if (!outcome.ok) {
        setError(outcome.error);
        return;
      }
      setError(null);
      setState(outcome.state);

      // Cover the screen only when the go actually changes hands, and only for
      // a game that hides something. Dots & Boxes keeps the turn on a closed
      // box, so this correctly stays out of the way there.
      const after = game.currentPlayer(outcome.state);
      if (after !== null && after !== seat && !game.result(outcome.state).over) {
        let secret: boolean;
        try {
          const first = JSON.stringify(game.view(outcome.state, 0));
          secret = Array.from({ length: playerCount }, (_, i) => i)
            .slice(1)
            .some((i) => JSON.stringify(game.view(outcome.state, i)) !== first);
        } catch {
          secret = true;
        }
        if (secret) setCovered(true);
      }
    },
    [game, seat, state, playerCount]
  );

  const takeSeat = useCallback(() => setCovered(false), []);

  const passDevice = useCallback(() => {
    setHeldSeat((s) => nextSeat(s, playerCount));
    setError(null);
    if (hidesInformation) setCovered(true);
  }, [hidesInformation, playerCount]);

  const playAgain = useCallback(() => {
    const nextRound = round + 1;
    const next = (nextRound % playerCount) as PlayerIndex;
    setRound(nextRound);
    setState(game.createInitial(next, nextRound, playerCount));
    setHeldSeat(next);
    setError(null);
    setCovered(false);
  }, [game, round, playerCount]);

  return {
    state,
    seat,
    view: game.view(state, seat),
    result,
    error,
    handingOver: covered,
    needsManualPass,
    sendMove,
    takeSeat,
    passDevice,
    playAgain,
  };
}
