"use client";

import { useRouter } from "next/navigation";
import { useState, useSyncExternalStore } from "react";
import { Button, Eyebrow } from "@/components/ui";
import { normalizeCode } from "@/lib/room";
import { getServerName, getStoredName, storeName, subscribeName } from "@/lib/useRoom";

export type GameCard = {
  id: string;
  name: string;
  tagline: string;
  blurb: string;
  estMinutes: number;
};

export function Lobby({ games }: { games: GameCard[] }) {
  const router = useRouter();
  const storedName = useSyncExternalStore(subscribeName, getStoredName, getServerName);
  // The draft wins once the field is touched; until then we show what's stored.
  const [draftName, setDraftName] = useState<string | null>(null);
  const name = draftName ?? storedName;
  const [joinCode, setJoinCode] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  function persistName(next: string) {
    setDraftName(next);
    storeName(next.trim());
  }

  async function startGame(gameId: string) {
    setError(null);
    setBusy(gameId);
    try {
      const res = await fetch("/api/rooms", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ gameId }),
      });
      const data = (await res.json()) as { code?: string; error?: string };
      if (!res.ok || !data.code) throw new Error(data.error ?? "Could not start that game");
      router.push(`/r/${data.code}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not start that game");
      setBusy(null);
    }
  }

  async function joinGame(event: React.FormEvent) {
    event.preventDefault();
    setError(null);
    const code = normalizeCode(joinCode);
    if (code.length < 6) {
      setError("Room codes are six characters");
      return;
    }
    setBusy("join");
    try {
      const res = await fetch(`/api/rooms/${code}`);
      if (!res.ok) {
        const data = (await res.json()) as { error?: string };
        throw new Error(data.error ?? "No room with that code");
      }
      router.push(`/r/${code}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "No room with that code");
      setBusy(null);
    }
  }

  return (
    <main className="mx-auto w-full max-w-4xl px-5 pb-20 pt-12 sm:pt-20">
      <header>
        <Eyebrow>Real-time · two players</Eyebrow>
        <h1
          className="mt-4 text-5xl leading-[0.95] tracking-tight sm:text-7xl"
          style={{ fontFamily: "var(--font-display)", fontWeight: 800 }}
        >
          Two players.
          <br />
          One board.
          <br />
          <span style={{ color: "var(--p1)" }}>Any distance.</span>
        </h1>

        {/* The wire — the same motif that shows presence inside a room. */}
        <div className="mt-9 flex items-center gap-3" aria-hidden>
          <span
            className="size-3 shrink-0 rounded-full"
            style={{ backgroundColor: "var(--p0)" }}
          />
          <svg className="wire-live h-2 flex-1" preserveAspectRatio="none" viewBox="0 0 100 2">
            <line x1="0" y1="1" x2="100" y2="1" stroke="var(--line-bright)" strokeWidth="1" />
          </svg>
          <span
            className="size-3 shrink-0 rounded-full"
            style={{ backgroundColor: "var(--p1)" }}
          />
        </div>
        <div className="mt-2 flex justify-between">
          <Eyebrow>You</Eyebrow>
          <Eyebrow>Whoever you send the link to</Eyebrow>
        </div>

        <p className="mt-8 max-w-lg text-[var(--haze)]">
          Pick a game, send the link, and play together in real time. No account, no install.
          Refresh or lose signal and you drop straight back into your seat.
        </p>
      </header>

      <section className="mt-12" aria-labelledby="your-name">
        <label htmlFor="name" id="your-name" className="eyebrow block">
          Your name
        </label>
        <input
          id="name"
          value={name}
          onChange={(e) => persistName(e.target.value)}
          placeholder="What should your opponent see?"
          maxLength={20}
          className="mt-2 w-full max-w-sm rounded-[var(--radius)] border border-[var(--line)] bg-[var(--ink-raised)] px-3 py-2 text-[var(--paper)] placeholder:text-[var(--haze)]/60 focus:border-[var(--line-bright)]"
        />
      </section>

      <section className="mt-12" aria-labelledby="pick-a-game">
        <Eyebrow className="mb-4">
          <span id="pick-a-game">Start a game</span>
        </Eyebrow>
        <ul className="grid gap-3 sm:grid-cols-3">
          {games.map((game) => (
            <li key={game.id}>
              <button
                onClick={() => startGame(game.id)}
                disabled={busy !== null}
                className="group flex h-full w-full flex-col rounded-[var(--radius)] border border-[var(--line)] bg-[var(--ink-raised)] p-4 text-left transition-colors hover:border-[var(--p1)] disabled:opacity-50"
              >
                <span
                  className="text-xl"
                  style={{ fontFamily: "var(--font-display)", fontWeight: 700 }}
                >
                  {game.name}
                </span>
                <span className="mt-1 text-sm" style={{ color: "var(--p1)" }}>
                  {game.tagline}
                </span>
                <span className="mt-3 flex-1 text-sm leading-relaxed text-[var(--haze)]">
                  {game.blurb}
                </span>
                <span className="eyebrow mt-4 flex items-center justify-between">
                  <span className="tabular">~{game.estMinutes} min</span>
                  <span className="text-[var(--paper)] opacity-0 transition-opacity group-hover:opacity-100">
                    {busy === game.id ? "Starting…" : "Start →"}
                  </span>
                </span>
              </button>
            </li>
          ))}
        </ul>
      </section>

      <section className="mt-10" aria-labelledby="join-a-game">
        <Eyebrow className="mb-3">
          <span id="join-a-game">Or join with a code</span>
        </Eyebrow>
        <form onSubmit={joinGame} className="flex flex-wrap gap-2">
          <input
            value={joinCode}
            onChange={(e) => setJoinCode(normalizeCode(e.target.value))}
            placeholder="ABC123"
            aria-label="Room code"
            className="tabular w-40 rounded-[var(--radius)] border border-[var(--line)] bg-[var(--ink-raised)] px-3 py-2 text-lg uppercase tracking-[0.2em] text-[var(--paper)] placeholder:text-[var(--haze)]/50 focus:border-[var(--line-bright)]"
          />
          <Button type="submit" variant="ghost" disabled={busy !== null}>
            {busy === "join" ? "Checking…" : "Join"}
          </Button>
        </form>
      </section>

      {error ? (
        <p className="mt-6 text-sm" style={{ color: "var(--bad)" }} role="alert">
          {error}
        </p>
      ) : null}
    </main>
  );
}
