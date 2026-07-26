"use client";

import { useEffect, useState } from "react";
import { AuthDialog, type AuthMode } from "@/components/AuthDialog";
import { Button, Eyebrow } from "@/components/ui";
import { useSession } from "@/lib/auth-client";

/*
  Your record. Signing in happens in the masthead dialog, not here — this
  section only ever shows what's been played.

  Outcome colour deliberately avoids red and blue. Those two are seats and
  nothing else in this system, so a win is yellow (the attention colour) and a
  loss is a plain keyline.
*/

type Summary = { played: number; wins: number; losses: number; draws: number };
type Game = {
  id: string;
  gameName: string;
  roomCode: string;
  outcome: "win" | "loss" | "draw";
  opponentName: string | null;
  finishedAt: string;
};

const OUTCOME_STYLE: Record<Game["outcome"], string> = {
  win: "bg-[var(--accent)] text-[var(--ink)]",
  loss: "text-[var(--muted)] shadow-[inset_0_0_0_2px_var(--faint)]",
  draw: "bg-[var(--faint)] text-[var(--ink)]",
};

function formatDate(iso: string): string {
  return new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

function Stat({ label, value, strong }: { label: string; value: number; strong?: boolean }) {
  return (
    <div
      className={`border-2 border-[var(--ink)] px-3 py-2.5 ${
        strong ? "bg-[var(--accent)]" : "bg-[var(--card)]"
      }`}
    >
      <div className="tabular text-2xl leading-none">{value}</div>
      <Eyebrow className="mt-1.5 leading-none text-[var(--ink)]">{label}</Eyebrow>
    </div>
  );
}

export function Account({ defaultName }: { defaultName: string }) {
  const { data: session, isPending } = useSession();
  const user = session?.user ?? null;
  const [dialogOpen, setDialogOpen] = useState(false);
  const [mode, setMode] = useState<AuthMode>("in");

  function openWith(next: AuthMode) {
    setMode(next);
    setDialogOpen(true);
  }

  /*
    History is stamped with the account it belongs to. Rendering is gated on
    that stamp matching the current user, so signing out and back in as someone
    else can never flash the previous account's games while the fetch is still
    in flight.
  */
  const [history, setHistory] = useState<{
    forUser: string;
    summary: Summary;
    games: Game[];
  } | null>(null);

  const userId = user?.id ?? null;

  useEffect(() => {
    if (!userId) return;
    let cancelled = false;

    void (async () => {
      const empty = { played: 0, wins: 0, losses: 0, draws: 0 };
      try {
        const res = await fetch("/api/history");
        if (!res.ok) throw new Error("Could not load your history");
        const data = (await res.json()) as { summary: Summary; games: Game[] };
        if (!cancelled) setHistory({ forUser: userId, ...data });
      } catch {
        if (!cancelled) setHistory({ forUser: userId, summary: empty, games: [] });
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [userId]);

  const mine = history && history.forUser === userId ? history : null;
  const summary = mine?.summary ?? null;
  const games = mine?.games ?? [];

  if (isPending) {
    return <p className="eyebrow mt-7">Checking your session…</p>;
  }

  // ---- signed out ---------------------------------------------------------

  if (!user) {
    return (
      <div className="mt-7 grid gap-8 md:grid-cols-12 md:items-start">
        <div className="md:col-span-6">
          <p className="max-w-[46ch] text-[1.0625rem] leading-[1.65] text-[var(--muted)]">
            Sign in and every finished game gets saved to your record — what you played, who
            against, and how it went.
          </p>
          <div className="mt-5 flex flex-wrap gap-3">
            <Button variant="ghost" onClick={() => openWith("in")}>
              Log in
            </Button>
            <Button onClick={() => openWith("up")}>Sign up</Button>
          </div>
        </div>
        <p className="max-w-[42ch] text-sm leading-[1.6] text-[var(--muted)] md:col-span-5 md:col-start-8">
          You never need an account to play. Games work exactly the same without one; signing in
          only adds the history.
        </p>
        <AuthDialog
          open={dialogOpen}
          onClose={() => setDialogOpen(false)}
          mode={mode}
          onModeChange={setMode}
          defaultName={defaultName}
        />
      </div>
    );
  }

  // ---- signed in ----------------------------------------------------------

  return (
    <div className="mt-7">
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Stat label="Played" value={summary?.played ?? 0} />
        <Stat label="Won" value={summary?.wins ?? 0} strong />
        <Stat label="Lost" value={summary?.losses ?? 0} />
        <Stat label="Drawn" value={summary?.draws ?? 0} />
      </div>

      <div className="mt-8">
        <Eyebrow className="border-b-2 border-[var(--ink)] pb-2 text-[var(--ink)]">
          Recent games
        </Eyebrow>

        {mine === null ? (
          <p className="eyebrow mt-4">Loading…</p>
        ) : games.length === 0 ? (
          <p className="mt-4 max-w-[46ch] text-sm leading-[1.6] text-[var(--muted)]">
            No finished games yet. Start one above — it lands here the moment it ends.
          </p>
        ) : (
          <ul className="mt-1">
            {games.map((game) => (
              <li
                key={game.id}
                className="flex flex-wrap items-center gap-x-4 gap-y-1 border-b border-[var(--faint)] py-3"
              >
                <span
                  className={`inline-block w-[4.5rem] shrink-0 px-2 py-1 text-center text-[0.6875rem] font-semibold uppercase tracking-[0.14em] ${
                    OUTCOME_STYLE[game.outcome]
                  }`}
                >
                  {game.outcome}
                </span>
                <span className="min-w-0 flex-1 truncate text-sm font-medium">
                  {game.gameName}
                  {game.opponentName ? (
                    <span className="font-normal text-[var(--muted)]"> vs {game.opponentName}</span>
                  ) : null}
                </span>
                <span className="tabular shrink-0 text-xs text-[var(--muted)]">
                  {game.roomCode}
                </span>
                <span className="tabular shrink-0 text-xs text-[var(--muted)]">
                  {formatDate(game.finishedAt)}
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
