"use client";

import { useEffect, useState } from "react";
import { Button, Eyebrow } from "@/components/ui";
import { signIn, signOut, signUp, useSession } from "@/lib/auth-client";

/*
  Accounts exist for one reason: to keep a record of games you've played.
  Everything else about Distance Games stays open — no account is needed to
  start, join, or finish a game, and this panel never blocks the board.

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
  return new Date(iso).toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
  });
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

  const [mode, setMode] = useState<"in" | "up">("in");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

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

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const result =
        mode === "up"
          ? await signUp.email({
              email: email.trim(),
              password,
              name: defaultName.trim() || email.trim().split("@")[0] || "Player",
            })
          : await signIn.email({ email: email.trim(), password });

      if (result.error) {
        setError(result.error.message ?? "That didn't work — check your details.");
        return;
      }
      setPassword("");
    } catch {
      setError("Could not reach the server. Try again.");
    } finally {
      setBusy(false);
    }
  }

  const field =
    "w-full border-2 border-[var(--ink)] bg-[var(--card)] px-3 py-2.5 text-[var(--ink)] " +
    "placeholder:text-[var(--muted)] focus:bg-[var(--accent-soft)]";

  // ---- loading ------------------------------------------------------------

  if (isPending) {
    return <p className="eyebrow mt-7">Checking your session…</p>;
  }

  // ---- signed out ---------------------------------------------------------

  if (!user) {
    return (
      <div className="mt-7 grid gap-8 md:grid-cols-12 md:items-start">
        <form onSubmit={submit} className="flex flex-col gap-3 md:col-span-5">
          <div className="flex gap-0">
            {/* A two-state switch, not two buttons — the pressed half is filled. */}
            {(["in", "up"] as const).map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => {
                  setMode(m);
                  setError(null);
                }}
                aria-pressed={mode === m}
                className={`press flex-1 border-2 border-[var(--ink)] px-3 py-2 text-sm font-semibold uppercase tracking-[0.12em] ${
                  mode === m
                    ? "bg-[var(--ink)] text-[var(--paper)]"
                    : "bg-[var(--card)] text-[var(--ink)] hover:bg-[var(--accent)]"
                } ${m === "up" ? "border-l-0" : ""}`}
              >
                {m === "in" ? "Sign in" : "Create account"}
              </button>
            ))}
          </div>

          <label className="eyebrow block text-[var(--ink)]" htmlFor="account-email">
            Email
          </label>
          <input
            id="account-email"
            type="email"
            autoComplete="email"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="you@example.com"
            className={`-mt-2 ${field}`}
          />

          <label className="eyebrow block text-[var(--ink)]" htmlFor="account-password">
            Password
          </label>
          <input
            id="account-password"
            type="password"
            autoComplete={mode === "up" ? "new-password" : "current-password"}
            required
            minLength={8}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder={mode === "up" ? "At least 8 characters" : "••••••••"}
            className={`-mt-2 ${field}`}
          />

          <div className="mt-1">
            <Button type="submit" disabled={busy}>
              {busy ? "Working…" : mode === "up" ? "Create account" : "Sign in"}
            </Button>
          </div>

          {error ? (
            <p role="alert">
              <span className="inline-block bg-[var(--p0)] px-3 py-1.5 text-sm font-medium text-white">
                {error}
              </span>
            </p>
          ) : null}
        </form>

        <div className="md:col-span-6 md:col-start-7">
          <p className="max-w-[46ch] text-[1.0625rem] leading-[1.65] text-[var(--muted)]">
            Sign in and every finished game gets saved to your record — what you played, who
            against, and how it went.
          </p>
          <p className="mt-4 max-w-[46ch] text-sm leading-[1.6] text-[var(--muted)]">
            You never need an account to play. Games work exactly the same without one; signing in
            only adds the history.
          </p>
        </div>
      </div>
    );
  }

  // ---- signed in ----------------------------------------------------------

  return (
    <div className="mt-7">
      <div className="flex flex-wrap items-center justify-between gap-4 border-b-2 border-[var(--ink)] pb-4">
        <div className="min-w-0">
          <Eyebrow>Signed in as</Eyebrow>
          <p className="display mt-1 truncate text-2xl leading-none">{user.name || user.email}</p>
        </div>
        <Button
          variant="ghost"
          onClick={() => {
            void signOut();
          }}
        >
          Sign out
        </Button>
      </div>

      <div className="mt-6 grid grid-cols-2 gap-3 sm:grid-cols-4">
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
