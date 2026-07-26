"use client";

import Link from "next/link";
import { useMemo, useState, useSyncExternalStore } from "react";
import { Button, Eyebrow, Panel, PlayerChip, StatusLine, Wire } from "@/components/ui";
import { RealtimeSurface } from "@/components/RealtimeSurface";
import { getBoard } from "@/games/boards";
import { getRealtimeGame } from "@/games/realtime";
import type { RealtimeRecord } from "@/games/realtime-server";
import { otherSeat, type BoardProps } from "@/games/types";
import { getPlayerId, getServerName, getStoredName, subscribeName, useRoom } from "@/lib/useRoom";

/**
 * The game-agnostic room shell. It owns identity, connection, presence, the
 * share panel, and the rematch flow — everything twelve games would otherwise
 * each reimplement. The only game-specific thing here is which Board renders.
 */
export function RoomClient({ code }: { code: string }) {
  const storedName = useSyncExternalStore(subscribeName, getStoredName, getServerName);
  return <ConnectedRoom code={code} name={storedName || "Player"} />;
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

function ConnectedRoom({ code, name }: { code: string; name: string }) {
  const { snapshot, connection, error, fatal, sendMove, requestRematch, sendSignal, onSignal } =
    useRoom(code, name);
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
            Rooms hold two players. Start your own and send the link to whoever you want to play.
          </p>
          <div className="mt-6 flex justify-center">
            <Link href="/">
              <Button>Start a new game</Button>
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
  const theirSeat = otherSeat(mySeat);
  const opponent = snapshot.players[theirSeat];
  const opponentHere = snapshot.presence[theirSeat];
  const bothConnected = snapshot.presence[0] && snapshot.presence[1];
  const Board = getBoard(snapshot.gameId) as React.ComponentType<BoardProps<unknown>> | undefined;
  const realtimeGame = getRealtimeGame(snapshot.gameId);

  const iVoted = snapshot.rematchVotes.includes(getPlayerId());
  const theyVoted = opponent ? snapshot.rematchVotes.includes(opponent.id) : false;

  let status: string;
  let tone: "idle" | "active" | "good" | "error" = "idle";

  if (snapshot.result.over) {
    if (snapshot.result.winner === null) {
      status = "A draw.";
    } else if (snapshot.result.winner === mySeat) {
      status = "You win.";
      tone = "good";
    } else {
      status = `${opponent?.name ?? "Your opponent"} wins.`;
    }
  } else if (!opponent) {
    status = "Waiting for someone to join.";
  } else if (!opponentHere) {
    status = `${opponent.name} lost connection — their seat is held.`;
    tone = "error";
  } else if (snapshot.status) {
    status = snapshot.status;
    tone = "active";
  } else if (snapshot.isMyTurn) {
    status = "Your move.";
    tone = "active";
  } else if (snapshot.turnSeat !== null) {
    status = `${opponent.name}'s move.`;
  } else {
    // Nobody holds the turn and the game didn't explain why — realtime games
    // have no turns at all, and their stage carries its own HUD. Say nothing
    // rather than inventing a turn that doesn't exist.
    status = "";
  }

  const played = snapshot.wins[0] + snapshot.wins[1] + snapshot.draws;

  return (
    <Shell code={code}>
      <div className="mt-5">
        <div className="flex items-end justify-between gap-3">
          <h1 className="display text-3xl leading-none">{snapshot.gameName}</h1>
          {played > 0 ? (
            /* The series, as two blocks of colour. Seat order, never rank order. */
            <span className="tabular flex items-center gap-2 text-sm leading-none">
              <span className="bg-[var(--p0)] px-2 py-1 text-white">{snapshot.wins[0]}</span>
              <span className="bg-[var(--p1)] px-2 py-1 text-white">{snapshot.wins[1]}</span>
              {snapshot.draws > 0 ? <span className="eyebrow">{snapshot.draws} drawn</span> : null}
            </span>
          ) : null}
        </div>

        {/* Two stations and the rule between them. */}
        <div className="mt-4 flex items-stretch">
          <div className="min-w-0 flex-1">
            <PlayerChip
              player={snapshot.players[0]}
              seat={0}
              connected={snapshot.presence[0]}
              isYou={mySeat === 0}
              active={!snapshot.result.over && snapshot.turnSeat === 0}
            />
          </div>
          <Wire live={bothConnected} />
          <div className="min-w-0 flex-1">
            <PlayerChip
              player={snapshot.players[1]}
              seat={1}
              connected={snapshot.presence[1]}
              isYou={mySeat === 1}
              active={!snapshot.result.over && snapshot.turnSeat === 1}
            />
          </div>
        </div>
      </div>

      {!opponent ? (
        <Panel className="block-shadow mt-5 p-5">
          <Eyebrow className="text-[var(--ink)]">Send this to your opponent</Eyebrow>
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
            They can open the link anywhere in the world, or type the code on the home page.
            You&apos;ll both start as soon as they arrive.
          </p>
        </Panel>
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
        {realtimeGame ? (
          // Played peer-to-peer: the server only ever learns who won.
          <RealtimeSurface
            game={realtimeGame}
            record={snapshot.view as RealtimeRecord}
            seat={mySeat}
            players={snapshot.players}
            presence={snapshot.presence}
            result={snapshot.result}
            sendMove={sendMove}
            sendSignal={sendSignal}
            onSignal={onSignal}
          />
        ) : Board ? (
          <Board
            view={snapshot.view}
            seat={mySeat}
            isMyTurn={snapshot.isMyTurn && opponentHere && !snapshot.result.over}
            result={snapshot.result}
            players={snapshot.players}
            presence={snapshot.presence}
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

      {snapshot.result.over ? (
        <div className="mt-6 flex flex-col items-center gap-3">
          <Button onClick={requestRematch} disabled={iVoted}>
            {iVoted ? "Waiting for your opponent…" : "Play again"}
          </Button>
          {theyVoted && !iVoted ? (
            <span className="bg-[var(--accent)] px-2.5 py-1 text-sm font-medium">
              {opponent?.name ?? "Your opponent"} wants a rematch.
            </span>
          ) : null}
        </div>
      ) : null}
    </Shell>
  );
}
