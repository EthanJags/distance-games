"use client";

import { useRouter } from "next/navigation";
import { useState, useSyncExternalStore } from "react";
import { Account } from "@/components/Account";
import { AuthButton } from "@/components/AuthButton";
import { GamePlate, HeroPlate } from "@/components/plates";
import { Button, buttonClass, Eyebrow, SectionRule } from "@/components/ui";
import { normalizeCode } from "@/lib/room";
import { getServerName, getStoredName, storeName, subscribeName } from "@/lib/useRoom";

/*
  The landing page.

  Proportion is the whole job here, so the numbers are deliberate rather than
  incidental:

  - One dominant element. The headline is the poster; the plate is subordinate
    art at 4 of 12 columns, top-aligned so it hangs from the same line the
    headline starts on. Vertically centring it made 220px of geometry outweigh
    the sentence, which is backwards.
  - Unequal columns. 7 / 4 with a gutter column between reads as a decision;
    the 1.35fr / 1fr it replaced read as an accident.
  - Rhythm over uniformity. Space inside a group is small (7), between a header
    and its content medium (7), and between sections large (24). Every gap the
    eye crosses should tell it how far it has travelled.
  - One measure for prose. 46ch — long enough to read, short enough to scan.
*/

export type GameCard = {
  id: string;
  name: string;
  tagline: string;
  blurb: string;
  estMinutes: number;
  /** Player counts this game supports. */
  seats: number[];
  /** True when the game can field a bot, so it can be played alone. */
  solo: boolean;
};

/**
 * A failed request's body, or `{}` when there isn't one. A crashed function
 * answers with an empty or HTML body, and letting `res.json()` throw on that
 * would replace the useful "could not start" message with a parser error.
 */
async function readJson<T extends object>(res: Response): Promise<Partial<T>> {
  try {
    return (await res.json()) as Partial<T>;
  } catch {
    return {};
  }
}

function ErrorNote({ message }: { message: string }) {
  return (
    <p className="mt-6" role="alert">
      <span className="inline-block bg-[var(--p0)] px-3 py-1.5 text-sm font-medium text-white">
        {message}
      </span>
    </p>
  );
}

export function Lobby({ games }: { games: GameCard[] }) {
  const router = useRouter();
  const storedName = useSyncExternalStore(subscribeName, getStoredName, getServerName);
  // The draft wins once the field is touched; until then we show what's stored.
  const [draftName, setDraftName] = useState<string | null>(null);
  const name = draftName ?? storedName;
  const [joinCode, setJoinCode] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  /** Tagged with where it came from, so it is drawn beside the thing that was clicked. */
  const [error, setErrorState] = useState<{
    at: "session" | "start" | "join";
    message: string;
  } | null>(null);
  const setError = (message: string | null, at: "session" | "start" | "join" = "join") =>
    setErrorState(message === null ? null : { at, message });
  /*
    Online sends a link to someone elsewhere; local puts both players on this
    keyboard. It changes what every card does, so it sits with the cards rather
    than in the masthead, and the cards restate it on their own face — a mode
    you can't see from the thing it modifies is a mode people click through.
  */
  const [mode, setMode] = useState<"online" | "local">("online");
  /*
    How many seats. This filters the list rather than greying it, because a
    disabled card still reads as a game you could play if you fiddled with it —
    and most of these are duels, so at 3 and 4 the honest answer is a shorter
    shelf, not a longer one wearing a lock.
  */
  const [seats, setSeats] = useState(2);
  /*
    1P is a seat count in the picker but not in the room: you still play a
    two-seat game, the other chair is just filled by the engine. Keeping it in
    the same control is worth the small dishonesty — "how many of us are there"
    is one question, and answering "one" is the most common case of it.
  */
  const solo = seats === 1;
  const shown = games.filter((g) =>
    solo ? g.solo && g.seats.includes(2) : g.seats.includes(seats)
  );

  function persistName(next: string) {
    setDraftName(next);
    storeName(next.trim());
  }

  /** An empty session: the players choose a game once they are in. */
  async function startSession() {
    setError(null);
    setBusy("session");
    try {
      const res = await fetch("/api/rooms", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
      });
      const data = await readJson<{ code?: string; error?: string }>(res);
      if (!res.ok || !data.code) throw new Error(data.error ?? "Could not start a session");
      router.push(`/r/${data.code}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not start a session", "session");
      setBusy(null);
    }
  }

  async function startGame(gameId: string) {
    setError(null);
    // Hot-seat needs no room, so there is nothing to await and nothing to fail.
    if (mode === "local" || solo) {
      router.push(solo ? `/local/${gameId}?seats=2&solo=1` : `/local/${gameId}?seats=${seats}`);
      return;
    }
    setBusy(gameId);
    try {
      const res = await fetch("/api/rooms", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ gameId, seats }),
      });
      const data = await readJson<{ code?: string; error?: string }>(res);
      if (!res.ok || !data.code) throw new Error(data.error ?? "Could not start that game");
      router.push(`/r/${data.code}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not start that game", "start");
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
        const data = await readJson<{ error?: string }>(res);
        throw new Error(data.error ?? "No room with that code");
      }
      router.push(`/r/${code}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "No room with that code");
      setBusy(null);
    }
  }

  // No width here on purpose: each caller sets its own, and a `w-full` baked in
  // would fight the room-code field's fixed width in an order-dependent way.
  const field =
    "border-2 border-[var(--ink)] bg-[var(--card)] px-3 py-2.5 text-[var(--ink)] " +
    "placeholder:text-[var(--muted)] focus:bg-[var(--accent-soft)]";

  return (
    <main className="mx-auto w-full max-w-[70rem] px-4 pb-24 sm:px-6">
      {/* ---- masthead ----------------------------------------------------- */}
      <div className="flex items-center justify-between gap-4 border-b-2 border-[var(--ink)] py-3.5">
        <Eyebrow className="text-[var(--ink)]">Distance Games</Eyebrow>
        <div className="flex items-center gap-5">
          <Eyebrow className="hidden lg:block">Real time · two players · no account</Eyebrow>
          <AuthButton defaultName={name} />
        </div>
      </div>

      {/* ---- hero --------------------------------------------------------- */}
      <header className="grid grid-cols-1 gap-12 pt-14 sm:pt-20 lg:grid-cols-12 lg:gap-0">
        {/* The message: seven columns, and everything in it is one thought. */}
        <div className="lg:col-span-7">
          <h1
            className="display leading-[0.87]"
            style={{ fontSize: "clamp(2.75rem, 7vw, 5.25rem)", letterSpacing: "-0.03em" }}
          >
            Two players.
            <br />
            One board.
            <br />
            <span className="relative inline-block">
              <span className="relative z-10">Any distance.</span>
              {/* The highlight is a flat block behind the words, not a colour on them. */}
              {/* Sits on the baseline like a marker stroke, not through the x-height. */}
              <span
                aria-hidden
                className="absolute inset-x-[-0.08em] bottom-[0.02em] z-0 h-[0.2em] bg-[var(--accent)]"
              />
            </span>
          </h1>

          <p className="mt-7 max-w-[46ch] text-[1.0625rem] leading-[1.65] text-[var(--muted)]">
            Start a session, send the link, and play game after game together in real time —
            pick the next one when this one ends. No account, no install.
            Refresh or lose signal and you drop straight back into your seat.
          </p>

          {/* The one input the hero needs: who your opponent will see. */}
          <div className="mt-9 max-w-[22rem]">
            <label htmlFor="name" className="eyebrow mb-2 block text-[var(--ink)]">
              Your name
            </label>
            <input
              id="name"
              value={name}
              onChange={(e) => persistName(e.target.value)}
              placeholder="What should your opponent see?"
              maxLength={20}
              className={`w-full ${field}`}
            />
          </div>

          {/*
            Two calls to action, weighted. Starting a game is the path we want;
            joining is for people who already have a code, so it takes the
            outlined treatment. Both are links — the real controls are the
            sections they scroll to, and duplicating those controls here would
            put two "start" affordances on one page.
          */}
          <div className="mt-8 flex flex-wrap items-center gap-3">
            <Button onClick={startSession} disabled={busy !== null}>
              {busy === "session" ? "Starting…" : "Start a session"}
            </Button>
            <a href="#join" className={buttonClass("ghost")}>
              Join with a code
            </a>
          </div>
          {error?.at === "session" ? <ErrorNote message={error.message} /> : null}
        </div>

        {/* The art: four of twelve columns, top-aligned, deliberately subordinate. */}
        <div className="lg:col-span-4 lg:col-start-9 lg:pt-2">
          <div className="frame block-shadow mx-auto max-w-[19rem] lg:mx-0 lg:max-w-none">
            <HeroPlate />
          </div>
        </div>
      </header>

      {/* ---- the connector: closes the hero, opens the page ---------------- */}
      <div className="mt-20 border-t-2 border-[var(--ink)] pt-5">
        <div className="flex items-center gap-4" aria-hidden>
          <span className="size-5 shrink-0 rounded-full border-2 border-[var(--ink)] bg-[var(--p0)]" />
          <span className="relative h-3 flex-1">
            <span className="absolute left-0 top-1/2 h-[3px] w-full -translate-y-1/2 bg-[var(--ink)]" />
            <span className="traverse absolute top-1/2 block size-3 bg-[var(--accent)]" />
          </span>
          <span className="size-5 shrink-0 rounded-full border-2 border-[var(--ink)] bg-[var(--p1)]" />
        </div>
        <div className="mt-2.5 flex justify-between gap-4">
          <Eyebrow>You</Eyebrow>
          <Eyebrow>Whoever you send the link to</Eyebrow>
        </div>
      </div>

      {/* ---- 01 games ------------------------------------------------------ */}
      <section id="start" className="mt-24 scroll-mt-8" aria-labelledby="pick-a-game">
        <SectionRule n="01">
          <span id="pick-a-game">Start a game</span>
        </SectionRule>

        {/* Two states of one control, so the choice reads as a switch rather
            than as two buttons that happen to sit together. */}
        <div className="mt-7 flex flex-wrap items-center gap-5">
          <div
            role="radiogroup"
            aria-label="How many players"
            className="inline-flex border-2 border-[var(--ink)] bg-[var(--card)]"
          >
            {[1, 2, 3, 4].map((n) => (
              <button
                key={n}
                role="radio"
                aria-checked={seats === n}
                onClick={() => setSeats(n)}
                className={`tabular px-4 py-2 text-sm font-medium ${
                  seats === n
                    ? "bg-[var(--ink)] text-[var(--paper)]"
                    : "text-[var(--ink)] hover:bg-[var(--accent-soft)]"
                }`}
              >
                {n}P
              </button>
            ))}
          </div>
          <div
            role="radiogroup"
            aria-label="How you want to play"
            className="inline-flex border-2 border-[var(--ink)] bg-[var(--card)]"
          >
            {(
              [
                ["online", "Online"],
                ["local", "Same screen"],
              ] as const
            ).map(([value, label]) => (
              <button
                key={value}
                role="radio"
                aria-checked={mode === value}
                onClick={() => setMode(value)}
                className={`px-4 py-2 text-sm font-medium tracking-wide transition-none ${
                  mode === value
                    ? "bg-[var(--ink)] text-[var(--paper)]"
                    : "text-[var(--ink)] hover:bg-[var(--accent-soft)]"
                }`}
              >
                {label}
              </button>
            ))}
          </div>
          <p className="max-w-[40ch] text-sm leading-[1.6] text-[var(--muted)]">
            {solo
              ? "You against the machine. No room, no link, nobody to wait for."
              : mode === "online"
              ? "Opens a session with this game up next — it starts when your players arrive, and you can switch games after. Or start an empty session above and choose together."
                : "Both players on this one keyboard. No room, no link, no waiting."}
          </p>
        </div>

        <ul className="mt-7 grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
          {shown.map((game, i) => (
            <li key={game.id}>
              <button
                onClick={() => startGame(game.id)}
                disabled={busy !== null}
                className="press group block-shadow flex h-full w-full flex-col border-2 border-[var(--ink)]
                           bg-[var(--card)] text-left hover:bg-[var(--accent-soft)]
                           disabled:opacity-45 disabled:shadow-none"
              >
                <span className="block border-b-2 border-[var(--ink)]">
                  <GamePlate id={game.id} index={i} />
                </span>

                <span className="flex flex-1 flex-col p-5">
                  <span className="display text-[1.5rem] leading-none">{game.name}</span>
                  <span className="eyebrow mt-2.5 text-[var(--ink)]">{game.tagline}</span>
                  <span className="mt-3.5 flex-1 text-sm leading-[1.6] text-[var(--muted)]">
                    {game.blurb}
                  </span>
                  <span className="mt-6 flex items-center justify-between border-t-2 border-[var(--ink)] pt-3">
                    <span className="eyebrow tabular">~{game.estMinutes} min</span>
                    <span className="eyebrow text-[var(--ink)]">
                      {busy === game.id
                        ? "Starting…"
                        : solo
                          ? "Play the bot →"
                          : mode === "local"
                            ? "Same screen →"
                            : "Start →"}
                    </span>
                  </span>
                </span>
              </button>
            </li>
          ))}
        </ul>
        {shown.length === 0 ? (
          <p className="mt-7 max-w-[46ch] text-sm leading-[1.6] text-[var(--muted)]">
            {solo
              ? "No game here can field a bot yet."
              : `Nothing seats ${seats} players yet. Most of these games are duels — try 2P, or pick a game below that says otherwise.`}
          </p>
        ) : null}
        {error?.at === "start" ? <ErrorNote message={error.message} /> : null}
      </section>

      {/* ---- 02 join ------------------------------------------------------- */}
      <section id="join" className="mt-24 scroll-mt-8" aria-labelledby="join-a-game">
        <SectionRule n="02">
          <span id="join-a-game">Already have a code?</span>
        </SectionRule>
        <div className="mt-7 grid gap-8 md:grid-cols-12 md:items-end">
          <form onSubmit={joinGame} className="flex flex-wrap items-stretch gap-3 md:col-span-6">
            <input
              value={joinCode}
              onChange={(e) => setJoinCode(normalizeCode(e.target.value))}
              placeholder="ABC123"
              aria-label="Room code"
              className={`tabular w-[10.5rem] text-lg uppercase tracking-[0.22em] ${field}`}
            />
            <Button type="submit" disabled={busy !== null}>
              {busy === "join" ? "Checking…" : "Join"}
            </Button>
          </form>
          <p className="max-w-[42ch] text-sm leading-[1.6] text-[var(--muted)] md:col-span-5 md:col-start-8">
            Six characters, from whoever started the room. Opening their link does the same thing.
          </p>
        </div>
        {error?.at === "join" ? <ErrorNote message={error.message} /> : null}
      </section>

      {/* ---- 03 account --------------------------------------------------- */}
      <section id="record" className="mt-24 scroll-mt-8" aria-labelledby="your-record">
        <SectionRule n="03">
          <span id="your-record">Your record</span>
        </SectionRule>
        <Account defaultName={name} />
      </section>

      <footer className="mt-28 flex items-center justify-between border-t-2 border-[var(--ink)] pt-4">
        <Eyebrow>Distance Games</Eyebrow>
        {/* The brand mark, echoing the masthead bar: three blocks, not two seats. */}
        <span className="flex items-center gap-1.5" aria-hidden>
          <span className="size-3 bg-[var(--p0)]" />
          <span className="size-3 bg-[var(--accent)]" />
          <span className="size-3 bg-[var(--p1)]" />
        </span>
      </footer>
    </main>
  );
}
