"use client";

import Link from "next/link";
import { useMemo, useState, useSyncExternalStore } from "react";
import { Button, Eyebrow, Panel, PlayerChip, StatusLine, Wire } from "@/components/ui";
import { getBoard } from "@/games/boards";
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
    <main className="mx-auto w-full max-w-3xl px-4 pb-16 pt-6">
      <div className="flex items-center justify-between gap-4">
        <Link
          href="/"
          className="eyebrow transition-colors hover:text-[var(--paper)]"
          style={{ fontWeight: 500 }}
        >
          ← Distance Games
        </Link>
        <span className="tabular text-sm tracking-[0.2em] text-[var(--haze)]">{code}</span>
      </div>
      {children}
    </main>
  );
}

function ConnectedRoom({ code, name }: { code: string; name: string }) {
  const { snapshot, connection, error, fatal, sendMove, requestRematch } = useRoom(code, name);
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
        <Panel className="mt-10 p-8 text-center">
          <h1 className="text-2xl" style={{ fontFamily: "var(--font-display)", fontWeight: 700 }}>
            {fatal}
          </h1>
          <p className="mx-auto mt-2 max-w-sm text-sm text-[var(--haze)]">
            Rooms hold two players. Start your own and send the link to whoever you want to play.
          </p>
          <div className="mt-6">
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
        <p className="mt-16 text-center text-sm text-[var(--haze)]">
          {connection === "reconnecting" ? "Reconnecting…" : "Connecting…"}
        </p>
      </Shell>
    );
  }

  const mySeat = snapshot.seat;
  const theirSeat = otherSeat(mySeat);
  const opponent = snapshot.players[theirSeat];
  const opponentHere = snapshot.presence[theirSeat];
  const bothConnected = snapshot.presence[0] && snapshot.presence[1];
  const Board = getBoard(snapshot.gameId) as React.ComponentType<BoardProps<unknown>> | undefined;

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
  } else {
    status = `${opponent.name}'s move.`;
  }

  return (
    <Shell code={code}>
      <div className="mt-5">
        <div className="flex items-center justify-between gap-2">
          <h1
            className="text-2xl leading-none"
            style={{ fontFamily: "var(--font-display)", fontWeight: 700 }}
          >
            {snapshot.gameName}
          </h1>
          {snapshot.wins[0] + snapshot.wins[1] + snapshot.draws > 0 ? (
            <span className="tabular text-sm text-[var(--haze)]">
              <span style={{ color: "var(--p0)" }}>{snapshot.wins[0]}</span>
              {" – "}
              <span style={{ color: "var(--p1)" }}>{snapshot.wins[1]}</span>
              {snapshot.draws > 0 ? ` · ${snapshot.draws} drawn` : ""}
            </span>
          ) : null}
        </div>

        {/* Two stations and the wire between them. */}
        <div className="mt-4 flex items-stretch gap-1">
          <div className="min-w-0 flex-1">
            <PlayerChip
              player={snapshot.players[0]}
              seat={0}
              connected={snapshot.presence[0]}
              isYou={mySeat === 0}
              active={!snapshot.result.over && snapshot.isMyTurn === (mySeat === 0)}
            />
          </div>
          <Wire live={bothConnected} />
          <div className="min-w-0 flex-1">
            <PlayerChip
              player={snapshot.players[1]}
              seat={1}
              connected={snapshot.presence[1]}
              isYou={mySeat === 1}
              active={!snapshot.result.over && snapshot.isMyTurn === (mySeat === 1)}
            />
          </div>
        </div>
      </div>

      {!opponent ? (
        <Panel className="mt-5 p-5">
          <Eyebrow>Send this to your opponent</Eyebrow>
          <div className="mt-3 flex flex-wrap items-center gap-3">
            <span
              className="tabular text-3xl tracking-[0.28em]"
              style={{ color: "var(--p1)", fontWeight: 600 }}
            >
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
          <p className="mt-3 text-sm text-[var(--haze)]">
            They can open the link anywhere in the world, or type the code on the home page.
            You&apos;ll both start as soon as they arrive.
          </p>
        </Panel>
      ) : null}

      <div className="mt-5">
        <StatusLine tone={tone}>{status}</StatusLine>
      </div>

      {connection !== "open" ? (
        <p className="mt-2 text-center text-xs" style={{ color: "var(--haze)" }}>
          {connection === "reconnecting" ? "Reconnecting…" : "Connecting…"}
        </p>
      ) : null}

      <div className="mt-4">
        {Board ? (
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
          <Panel className="p-6 text-center text-sm text-[var(--haze)]">
            No board is registered for “{snapshot.gameId}”.
          </Panel>
        )}
      </div>

      {error ? (
        <p className="mt-3 text-center text-sm" style={{ color: "var(--bad)" }} role="alert">
          {error}
        </p>
      ) : null}

      {snapshot.result.over ? (
        <div className="mt-6 flex flex-col items-center gap-2">
          <Button onClick={requestRematch} disabled={iVoted}>
            {iVoted ? "Waiting for your opponent…" : "Play again"}
          </Button>
          {theyVoted && !iVoted ? (
            <p className="text-sm" style={{ color: "var(--good)" }}>
              {opponent?.name ?? "Your opponent"} wants a rematch.
            </p>
          ) : null}
        </div>
      ) : null}
    </Shell>
  );
}
