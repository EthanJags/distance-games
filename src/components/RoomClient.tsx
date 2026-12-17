"use client";

import Link from "next/link";
import { Fragment, useMemo, useState, useSyncExternalStore } from "react";
import { GamePlate } from "@/components/plates";
import { Button, Eyebrow, Panel, PlayerChip, StatusLine, Wire } from "@/components/ui";
import { RealtimeSurface } from "@/components/RealtimeSurface";
import { getBoard } from "@/games/boards";
import { getRealtimeGame } from "@/games/realtime";
import type { RealtimeRecord } from "@/games/realtime-server";
import { seatColor, type BoardProps } from "@/games/types";
import { getPlayerId, getServerName, getStoredName, subscribeName, useRoom } from "@/lib/useRoom";

/** What the chooser needs to draw a game. */
export type SessionGame = {
  id: string;
  name: string;
  tagline: string;
  estMinutes: number;
  seats: number[];
};

/**
 * The game-agnostic session shell. It owns identity, connection, presence, the
 * share panel, choosing a game, and the between-games flow — everything twelve
 * games would otherwise each reimplement. The only game-specific thing here is
 * which Board renders.
 */
export function RoomClient({ code, games }: { code: string; games: SessionGame[] }) {
  const storedName = useSyncExternalStore(subscribeName, getStoredName, getServerName);
  return <ConnectedRoom code={code} games={games} name={storedName || "Player"} />;
}

function Shell({ code, children }: { code: string; children: React.ReactNode }) {
  return (
    <main className="mx-auto w-full max-w-3xl px-4 pb-16 pt-5">
      <div className="flex items-center justify-between gap-4 border-b-2 border-[var(--ink)] pb-2.5">
        <Link href="/" className="eyebrow text-[var(--ink)] hover:text-[var(--p1)]">
          ← Distance Games
        </Link>
        <span className="tabular bg-[var(--ink)] px-2 py-1 text-xs tracking-[0.22em] text-[var(--paper)]">
          {code}
        </span>
      </div>
      {children}
    </main>
  );
}

function ConnectedRoom({
  code,
  games,
  name,
}: {
  code: string;
  games: SessionGame[];
  name: string;
}) {
  const {
    snapshot,
    connection,
    error,
    fatal,
    sendMove,
    requestRematch,
    pickGame,
    chooseAnother,
    sendSignal,
    onSignal,
  } = useRoom(code, name);
  const [copied, setCopied] = useState<"link" | "code" | null>(null);

  const shareUrl = useMemo(
    () => (typeof window === "undefined" ? "" : `${window.location.origin}/r/${code}`),
    [code]
  );

  async function copy(what: "link" | "code") {
    try {
      await navigator.clipboard.writeText(what === "link" ? shareUrl : code);
      setCopied(what);
      setTimeout(() => setCopied(null), 1800);
    } catch {
      // Clipboard blocked — the code is on screen to read out anyway.
    }
  }

  if (fatal) {
    return (
      <Shell code={code}>
        <Panel className="block-shadow mt-10 p-8 text-center">
          <h1 className="display text-3xl">{fatal}</h1>
          <p className="mx-auto mt-3 max-w-sm text-sm text-[var(--muted)]">
            A session holds up to four players. Start your own and send the link to whoever you
            want to play.
          </p>
          <div className="mt-6 flex justify-center">
            <Link href="/">
              <Button>Start a session</Button>
            </Link>
          </div>
        </Panel>
      </Shell>
    );
  }

  if (!snapshot) {
    return (
      <Shell code={code}>
        <div className="mt-20">
          <StatusLine>{connection === "reconnecting" ? "Reconnecting…" : "Connecting…"}</StatusLine>
        </div>
      </Shell>
    );
  }

  const mySeat = snapshot.seat;
  const choosing = snapshot.gameId === null;

  // The whole session: who is in it, and who is connected right now.
  const members = snapshot.members
    .map((player, seat) => ({ player, seat, here: snapshot.memberPresence[seat] === true }))
    .filter((m): m is { player: NonNullable<typeof m.player>; seat: number; here: boolean } => m.player !== null);
  const hereCount = members.filter((m) => m.here).length;
  const alone = members.length < 2;

  /*
    The current game's table. "The opponent" is only a thing in a duel; past
    two seats what matters is who has dropped, so that is computed for every
    seat and the duel wording falls out of it.
  */
  const gameOthers = snapshot.players
    .map((player, seat) => ({ player, seat, here: snapshot.presence[seat] === true }))
    .filter((entry) => entry.seat !== mySeat);
  const droppedOut = gameOthers.filter((o) => o.player !== null && !o.here);
  const everyoneHere = droppedOut.length === 0;

  const Board = snapshot.gameId
    ? (getBoard(snapshot.gameId) as React.ComponentType<BoardProps<unknown>> | undefined)
    : undefined;
  const realtimeGame = snapshot.gameId ? getRealtimeGame(snapshot.gameId) : undefined;

  const iVoted = snapshot.rematchVotes.includes(getPlayerId());
  const voters = members.filter(
    (m) => m.seat !== mySeat && snapshot.rematchVotes.includes(m.player.id)
  );

  let status = "";
  let tone: "idle" | "active" | "good" | "error" = "idle";

  if (choosing) {
    if (alone) status = "Waiting for someone to join.";
    else if (snapshot.queued && hereCount < snapshot.queued.seats) {
      const missing = snapshot.queued.seats - hereCount;
      status = `${snapshot.queued.gameName} starts when ${missing} more ${missing === 1 ? "player arrives" : "players arrive"}.`;
    } else {
      status = "Pick a game — anyone can.";
      tone = "active";
    }
  } else if (snapshot.result.over) {
    if (snapshot.result.winner === null) {
      status = "A draw.";
    } else if (snapshot.playing && snapshot.result.winner === mySeat) {
      status = "You win.";
      tone = "good";
    } else {
      const victor = snapshot.players[snapshot.result.winner];
      status = `${victor?.name ?? `Seat ${snapshot.result.winner + 1}`} wins.`;
    }
  } else if (!snapshot.playing) {
    status = `${snapshot.gameName} is under way. You're in the next game.`;
  } else if (droppedOut.length > 0) {
    const who = droppedOut.map((o) => o.player!.name).join(", ");
    status = `${who} lost connection — ${droppedOut.length === 1 ? "their seat is" : "their seats are"} held.`;
    tone = "error";
  } else if (snapshot.status) {
    status = snapshot.status;
    tone = "active";
  } else if (snapshot.isMyTurn) {
    status = "Your move.";
    tone = "active";
  } else if (snapshot.turnSeat !== null) {
    status = `${snapshot.players[snapshot.turnSeat]?.name ?? "Someone else"}'s move.`;
  }
  // Otherwise nobody holds the turn and the game didn't say why — realtime
  // games have no turns, and their stage carries its own HUD. Say nothing.

  const played = snapshot.wins.reduce((a, b) => a + b, 0) + snapshot.draws;

  return (
    <Shell code={code}>
      <div className="mt-5">
        <div className="flex items-end justify-between gap-3">
          <div className="min-w-0">
            <Eyebrow>Session</Eyebrow>
            <h1 className="display mt-1 text-3xl leading-none">
              {snapshot.gameName ?? "Choose a game"}
            </h1>
          </div>
          {played > 0 ? (
            /* The session's series, as blocks of colour. Seat order, never rank order. */
            <span className="tabular flex items-center gap-2 text-sm leading-none">
              {members.map((m) => (
                <span
                  key={m.seat}
                  className="px-2 py-1"
                  title={m.player.name}
                  style={{
                    background: seatColor(m.seat),
                    // Seat 2 is the accent, which is far too light to carry
                    // white text; the rest are dark enough to need it.
                    color: m.seat === 2 ? "var(--ink)" : "#fff",
                  }}
                >
                  {snapshot.wins[m.seat] ?? 0}
                </span>
              ))}
              {snapshot.draws > 0 ? <span className="eyebrow">{snapshot.draws} drawn</span> : null}
            </span>
          ) : null}
        </div>

        {/*
          The stations. In a duel, the rule runs between them as it always has;
          beyond that the row wraps rather than crushing four chips into a phone
          width, and the wire is dropped — a line between four stations would
          draw a chain, which is the wrong picture for a free-for-all.
        */}
        <div className="mt-4 flex flex-wrap items-stretch gap-y-3">
          {(alone ? [...members, null] : members).map((m, i) => {
            const pair = members.length <= 2;
            return (
              <Fragment key={m?.seat ?? "open"}>
                {i > 0 && pair ? <Wire live={members.length === 2 && hereCount === 2} /> : null}
                <div className={pair ? "min-w-0 flex-1" : "min-w-0 basis-1/2 px-1 sm:basis-1/4"}>
                  <PlayerChip
                    player={m?.player ?? null}
                    seat={m?.seat ?? members.length}
                    connected={m?.here ?? false}
                    isYou={m?.seat === mySeat}
                    active={
                      !choosing && !snapshot.result.over && m !== null && snapshot.turnSeat === m.seat
                    }
                  />
                  {m && !choosing && m.seat >= snapshot.seatCount ? (
                    <Eyebrow className="mt-1 block text-center">next game</Eyebrow>
                  ) : null}
                </div>
              </Fragment>
            );
          })}
        </div>
      </div>

      {alone ? (
        <Panel className="block-shadow mt-5 p-5">
          <Eyebrow className="text-[var(--ink)]">Send this to whoever you&apos;re playing</Eyebrow>
          <div className="mt-3 flex flex-wrap items-center gap-4">
            {/* The code is the one thing on this screen that must be read aloud. */}
            <span className="tabular bg-[var(--accent)] px-3 py-1.5 text-3xl leading-none tracking-[0.24em]">
              {code}
            </span>
            <div className="flex gap-2">
              <Button variant="ghost" onClick={() => copy("code")}>
                {copied === "code" ? "Copied" : "Copy code"}
              </Button>
              <Button onClick={() => copy("link")}>
                {copied === "link" ? "Link copied" : "Copy link"}
              </Button>
            </div>
          </div>
          <p className="mt-4 text-sm text-[var(--muted)]">
            One link for the whole session. Play as many games as you like — pick the next one
            when this one ends, and the score carries over. Up to four can join.
          </p>
        </Panel>
      ) : members.length < snapshot.members.length ? (
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <Eyebrow>Room for {snapshot.members.length - members.length} more</Eyebrow>
          <button
            type="button"
            onClick={() => copy("link")}
            className="eyebrow press border-2 border-[var(--ink)] px-2 py-1 text-[var(--ink)] hover:bg-[var(--accent)]"
          >
            {copied === "link" ? "Link copied" : "Copy invite link"}
          </button>
        </div>
      ) : null}

      {status ? (
        <div className="mt-5">
          <StatusLine tone={tone}>{status}</StatusLine>
        </div>
      ) : null}

      {connection !== "open" ? (
        <p className="eyebrow mt-2 text-center">
          {connection === "reconnecting" ? "Reconnecting…" : "Connecting…"}
        </p>
      ) : null}

      <div className="mt-4">
        {choosing ? (
          <Chooser
            games={games}
            players={hereCount}
            disabled={alone || connection !== "open"}
            queued={snapshot.queued?.gameId ?? null}
            onPick={pickGame}
          />
        ) : !snapshot.playing ? (
          <Panel className="p-6 text-center text-sm text-[var(--muted)]">
            You joined partway through. When this game ends you&apos;ll be dealt into the next one.
          </Panel>
        ) : realtimeGame ? (
          // Played peer-to-peer: the server only ever learns who won.
          <RealtimeSurface
            // A fresh surface per game, so a realtime game picked after another
            // never inherits the last one's connection or world.
            key={`${snapshot.gameId}:${(snapshot.view as RealtimeRecord).round}`}
            game={realtimeGame}
            record={snapshot.view as RealtimeRecord}
            seat={mySeat}
            players={snapshot.players}
            presence={snapshot.presence}
            seatCount={snapshot.seatCount}
            result={snapshot.result}
            sendMove={sendMove}
            sendSignal={sendSignal}
            onSignal={onSignal}
          />
        ) : Board ? (
          <Board
            key={snapshot.gameId}
            view={snapshot.view}
            seat={mySeat}
            isMyTurn={snapshot.isMyTurn && everyoneHere && !snapshot.result.over}
            result={snapshot.result}
            players={snapshot.players}
            presence={snapshot.presence}
            playerCount={snapshot.seatCount}
            sendMove={sendMove}
            error={error}
          />
        ) : (
          <Panel className="p-6 text-center text-sm text-[var(--muted)]">
            No board is registered for “{snapshot.gameId}”.
          </Panel>
        )}
      </div>

      {error ? (
        <div className="mt-3" role="alert">
          <StatusLine tone="error">{error}</StatusLine>
        </div>
      ) : null}

      {!choosing && snapshot.result.over ? (
        <div className="mt-6 flex flex-col items-center gap-3">
          <div className="flex flex-wrap justify-center gap-3">
            <Button onClick={requestRematch} disabled={iVoted}>
              {iVoted ? "Waiting for the others…" : `Play ${snapshot.gameName} again`}
            </Button>
            <Button variant="ghost" onClick={chooseAnother}>
              Choose another game
            </Button>
          </div>
          {voters.length > 0 && !iVoted ? (
            <span className="bg-[var(--accent)] px-2.5 py-1 text-sm font-medium">
              {voters.map((v) => v.player.name).join(", ")}{" "}
              {voters.length === 1 ? "wants" : "want"} to play again.
            </span>
          ) : null}
        </div>
      ) : null}

      {!choosing && !snapshot.result.over && snapshot.playing ? (
        <div className="mt-8 flex justify-center">
          <button
            type="button"
            onClick={chooseAnother}
            className="eyebrow text-[var(--muted)] underline-offset-4 hover:text-[var(--ink)] hover:underline"
          >
            End this game and choose another
          </button>
        </div>
      ) : null}
    </Shell>
  );
}

/**
 * The shelf, inside a session. Every game is listed; the ones that cannot seat
 * this many people say so instead of vanishing, because here the count is
 * something that changes — the next arrival may well unlock them.
 */
function Chooser({
  games,
  players,
  disabled,
  queued,
  onPick,
}: {
  games: SessionGame[];
  players: number;
  disabled: boolean;
  queued: string | null;
  onPick: (gameId: string) => void;
}) {
  const sorted = [...games].sort(
    (a, b) => Number(b.seats.includes(players)) - Number(a.seats.includes(players))
  );
  return (
    <ul className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
      {sorted.map((game, i) => {
        const fits = game.seats.includes(players);
        return (
          <li key={game.id}>
            <button
              type="button"
              onClick={() => onPick(game.id)}
              disabled={disabled || !fits}
              className="press group block-shadow flex h-full w-full flex-col border-2 border-[var(--ink)]
                         bg-[var(--card)] text-left hover:bg-[var(--accent-soft)]
                         disabled:opacity-45 disabled:shadow-none disabled:hover:bg-[var(--card)]"
            >
              <span className="block border-b-2 border-[var(--ink)]">
                <GamePlate id={game.id} index={i} />
              </span>
              <span className="flex flex-1 flex-col p-4">
                <span className="display text-[1.25rem] leading-none">{game.name}</span>
                <span className="eyebrow mt-2 text-[var(--ink)]">{game.tagline}</span>
                <span className="mt-4 flex items-center justify-between border-t-2 border-[var(--ink)] pt-2.5">
                  <span className="eyebrow tabular">~{game.estMinutes} min</span>
                  <span className="eyebrow text-[var(--ink)]">
                    {queued === game.id
                      ? "Up next"
                      : fits
                        ? "Play →"
                        : `${game.seats.join("/")} players`}
                  </span>
                </span>
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}
