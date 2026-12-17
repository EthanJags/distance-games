"use client";

import Link from "next/link";
import { createElement, useMemo, useSyncExternalStore } from "react";
import { TouchControls } from "@/components/TouchControls";
import { Button, Eyebrow, Panel, SeatMark, StatusLine } from "@/components/ui";
import { getBoard } from "@/games/boards";
import { getGame } from "@/games/registry";
import { getRealtimeGame } from "@/games/realtime";
import { getStage } from "@/games/stages";
import { isRealtime, type GameResult, type PlayerMeta, type Seat } from "@/games/types";
import { LOCAL_NET, useLocalMatch } from "@/lib/local/useLocalMatch";
import { useLocalTurns } from "@/lib/local/useLocalTurns";

/**
 * The hot-seat counterpart to `RoomClient`.
 *
 * Same games, same engines, same stages — the difference is that there is no
 * room, no socket and no opponent to wait for, so everything the room shell
 * exists to manage (identity, presence, share links, rematch voting) simply
 * isn't here. Both seats are present by definition and the match starts the
 * moment the page does.
 */

/** Everyone is on this keyboard, so nobody needs a name typed for them. */
function localPlayers(count: number, solo = false): PlayerMeta[] {
  return Array.from({ length: count }, (_, i) => ({
    id: `local-${i}`,
    // Calling a machine "Player 2" is a small lie that makes the result screen
    // read wrong ("Player 2 wins" when nobody was sitting there).
    name: solo ? (i === 0 ? "You" : count > 2 ? `Bot ${i}` : "Bot") : `Player ${i + 1}`,
  }));
}

function allPresent(count: number): boolean[] {
  return Array.from({ length: count }, () => true);
}

function Shell({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <main className="mx-auto w-full max-w-3xl px-4 pb-16 pt-5">
      <div className="flex items-center justify-between gap-4 border-b-2 border-[var(--ink)] pb-2.5">
        <Link href="/" className="eyebrow text-[var(--ink)] hover:text-[var(--p1)]">
          ← Distance Games
        </Link>
        <span className="tabular bg-[var(--ink)] px-2 py-1 text-xs tracking-[0.22em] text-[var(--paper)]">
          {title}
        </span>
      </div>
      {children}
    </main>
  );
}

function Outcome({
  result,
  players,
  onPlayAgain,
}: {
  result: GameResult;
  players: PlayerMeta[];
  onPlayAgain: () => void;
}) {
  if (!result.over) return null;
  return (
    <div className="mt-6 flex flex-col items-center gap-3">
      <div className="flex items-center gap-2.5">
        {result.winner === null ? (
          <span className="display text-2xl">A draw.</span>
        ) : (
          <>
            <SeatMark seat={result.winner} />
            <span className="display text-2xl">{players[result.winner]?.name} wins.</span>
          </>
        )}
      </div>
      <Button onClick={onPlayAgain}>Play again</Button>
    </div>
  );
}

function Missing({ what, id }: { what: string; id: string }) {
  return (
    <Shell title="LOCAL">
      <Panel className="mt-10 p-8 text-center">
        <h1 className="display text-2xl">No {what} for “{id}”.</h1>
        <p className="mt-3 text-sm text-[var(--muted)]">
          Every game is registered in two places; this one is missing from the second.
        </p>
        <div className="mt-6 flex justify-center">
          <Link href="/">
            <Button>Back to the games</Button>
          </Link>
        </div>
      </Panel>
    </Shell>
  );
}

const noSubscribe = () => () => {};

export function LocalClient({
  gameId,
  seatCount = 2,
  solo = false,
}: {
  gameId: string;
  seatCount?: number;
  solo?: boolean;
}) {
  /*
    Local play is built entirely in the browser. Rendering it on the server too
    would build the opening state twice, and a game that deals from real
    entropy (poker) deals different cards each time — a hydration mismatch.
  */
  const hydrated = useSyncExternalStore(noSubscribe, () => true, () => false);
  if (!hydrated) return null;
  const realtime = getRealtimeGame(gameId);
  if (realtime) return <LocalRealtime gameId={gameId} seatCount={seatCount} solo={solo} />;
  const turn = getGame(gameId);
  if (turn && !isRealtime(turn))
    return <LocalTurnBased gameId={gameId} seatCount={seatCount} solo={solo} />;
  return <Missing what="game" id={gameId} />;
}

/* ---- realtime: one world, two sets of keys ------------------------------- */

/** In solo play you are seat 0 and every other seat is the engine's own bot. */
function botSeatsFor(seatCount: number, solo: boolean): Seat[] {
  return solo ? Array.from({ length: seatCount - 1 }, (_, i) => i + 1) : [];
}

function LocalRealtime({
  gameId,
  seatCount,
  solo,
}: {
  gameId: string;
  seatCount: number;
  solo: boolean;
}) {
  const game = getRealtimeGame(gameId)!;
  // A fixed opening seed: the world must be identical on every visit for the
  // same reason it must match across two peers online — it is derived, never
  // rolled. `useLocalMatch` moves it on each rematch.
  // Stable across renders, or the simulation loop would restart every frame.
  const botSeats = useMemo(() => botSeatsFor(seatCount, solo), [seatCount, solo]);
  const { worldRef, setInput, result, playAgain, round } = useLocalMatch(game, 1, seatCount, botSeats);
  const players = localPlayers(seatCount, solo);
  const stage = getStage(gameId);
  if (!stage) return <Missing what="stage" id={gameId} />;

  return (
    <Shell title={`${game.name.toUpperCase()} · LOCAL`}>
      <div className="mt-4">
        {createElement(stage, {
          // Remounted per round so a stage holding its own transient state
          // (held keys, animation phase) starts clean on a rematch.
          key: round,
          worldRef: worldRef as never,
          seat: 0,
          isHost: true,
          setInput: setInput as never,
          hotseat: true,
          net: LOCAL_NET,
          players,
          presence: allPresent(seatCount),
          playerCount: seatCount,
          result,
        } as never)}
        {/* Synthesises each seat's own keys, so no stage needs touch code. */}
        <TouchControls hotseatSeats={solo ? 1 : seatCount} />
      </div>
      <Outcome result={result} players={players} onPlayAgain={playAgain} />
    </Shell>
  );
}

/* ---- turn-based: pass and play ------------------------------------------- */

function LocalTurnBased({
  gameId,
  seatCount,
  solo,
}: {
  gameId: string;
  seatCount: number;
  solo: boolean;
}) {
  const game = getGame(gameId)!;
  const {
    state,
    seat,
    viewer,
    canMove,
    view,
    result,
    error,
    handingOver,
    needsManualPass,
    sendMove,
    takeSeat,
    passDevice,
    playAgain,
  } = useLocalTurns(game, seatCount, useMemo(() => botSeatsFor(seatCount, solo), [seatCount, solo]));
  const players = localPlayers(seatCount, solo);
  // Looked up from a module-level map and rendered via `createElement`, for the
  // same reason `RealtimeSurface` does it: this is a registry lookup, not a
  // component defined here, and the distinction matters to React's identity.
  const board = getBoard(gameId);
  if (!board) return <Missing what="board" id={gameId} />;

  const status = game.statusFor?.(state, viewer) ?? null;

  return (
    <Shell title={`${game.name.toUpperCase()} · LOCAL`}>
      {/* Whose device it is right now. The one thing pass-and-play must be
          unambiguous about, so it sits above the board and uses the seat mark
          rather than colour alone. */}
      <div className="mt-5 flex flex-wrap items-center justify-between gap-3 border-b-2 border-[var(--ink)] pb-3">
        <div className="flex items-center gap-2.5">
          <SeatMark seat={seat} />
          <span className="display text-xl">
            {result.over
              ? "Game over"
              : solo && seat === viewer
                ? "Your turn"
                : `${players[seat]?.name}'s turn`}
          </span>
        </div>
        {needsManualPass ? (
          <Button variant="ghost" onClick={passDevice}>
            Pass to {players[(seat + 1) % seatCount]?.name}
          </Button>
        ) : null}
      </div>

      {status ? (
        <div className="mt-4">
          <StatusLine tone="active">{status}</StatusLine>
        </div>
      ) : null}

      {handingOver ? (
        <Panel className="block-shadow mt-6 p-10 text-center">
          <Eyebrow className="text-[var(--ink)]">Pass the device</Eyebrow>
          <div className="mt-4 flex items-center justify-center gap-3">
            <SeatMark seat={seat} />
            <span className="display text-3xl">{players[seat]?.name}</span>
          </div>
          <p className="mx-auto mt-4 max-w-sm text-sm text-[var(--muted)]">
            This game hides information, so the board stays covered until the
            right player is looking at it.
          </p>
          <div className="mt-7 flex justify-center">
            <Button onClick={takeSeat}>I&apos;m {players[seat]?.name} — show the board</Button>
          </div>
        </Panel>
      ) : (
        <div className="mt-4">
          {createElement(board, {
            view: view as never,
            seat: viewer,
            isMyTurn: canMove,
            result,
            players,
            presence: allPresent(seatCount),
            playerCount: seatCount,
            sendMove,
            error,
          } as never)}
        </div>
      )}

      {error ? (
        <div className="mt-3" role="alert">
          <StatusLine tone="error">{error}</StatusLine>
        </div>
      ) : null}

      <Outcome result={result} players={players} onPlayAgain={playAgain} />
    </Shell>
  );
}
