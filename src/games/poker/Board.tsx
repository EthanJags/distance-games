"use client";

import { useEffect, useMemo, useState } from "react";
import { Eyebrow, Panel, SeatMark, StatusLine } from "@/components/ui";
import type { BoardProps, Seat } from "@/games/types";
import { seatColor } from "@/games/types";
import { RANKS, rankOf, suitOf } from "./cards";
import { HANDS_PER_LEVEL, optionsFor, potSize, type PokerAction, type PokerView } from "./engine";

/*
  Poker, at a table drawn in the house system.

  Red is seat 0 and nothing else, so the suits cannot be red and black. They
  are all ink instead, and carried by weight the way chess carries its sides:
  spades and clubs solid, hearts and diamonds hollow. Four shapes, two fills —
  either alone tells a flush apart.

  Yellow is the affordance, as everywhere: whose action it is, and the raise
  you are about to make. Chips and the dealer button are round, because they
  are round objects; everything else is square.

  Every action is on the keyboard. The bindings sit under the action bar so
  nobody has to discover them, and a seat that can check is never folded by a
  stray F — the key asks for a check instead.
*/

const SUIT_GLYPH = ["♠", "♡", "♢", "♣"];

function Card({ card, size = "md", dim = false }: { card: number; size?: "sm" | "md" | "lg"; dim?: boolean }) {
  const box =
    size === "lg"
      ? "h-[4.6rem] w-[3.3rem] text-[1.35rem]"
      : size === "md"
        ? "h-[3.6rem] w-[2.6rem] text-[1.05rem]"
        : "h-[2.3rem] w-[1.65rem] text-[0.75rem]";
  if (card < 0) {
    // The back: ink, with a paper lattice so it reads as a card, not a hole.
    return (
      <span
        aria-label="face-down card"
        className={`${box} block shrink-0 border-2 border-[var(--ink)]`}
        style={{
          backgroundColor: "var(--ink)",
          backgroundImage:
            "repeating-linear-gradient(45deg, transparent 0 5px, color-mix(in srgb, var(--paper) 22%, transparent) 5px 6px)",
          opacity: dim ? 0.4 : 1,
        }}
      />
    );
  }
  const rank = RANKS[rankOf(card)];
  const suit = SUIT_GLYPH[suitOf(card)];
  return (
    <span
      aria-label={`${rank === "T" ? "10" : rank} of ${["spades", "hearts", "diamonds", "clubs"][suitOf(card)]}`}
      className={`${box} animate-pop grid shrink-0 place-items-center border-2 border-[var(--ink)] bg-[var(--card)] font-medium leading-none`}
      style={{ opacity: dim ? 0.4 : 1 }}
    >
      <span className="flex flex-col items-center gap-[0.1em]">
        <span className="tabular">{rank === "T" ? "10" : rank}</span>
        <span aria-hidden style={{ fontFamily: '"Segoe UI Symbol", "Noto Sans Symbols 2", "DejaVu Sans", serif' }}>
          {suit}
        </span>
      </span>
    </span>
  );
}

function EmptySlot({ size = "md" }: { size?: "md" | "lg" }) {
  const box = size === "lg" ? "h-[4.6rem] w-[3.3rem]" : "h-[3.6rem] w-[2.6rem]";
  return <span aria-hidden className={`${box} block shrink-0 border-2 border-dashed border-[var(--faint)]`} />;
}

/** A stack of chips in front of a seat: what they have put in this street. */
function Bet({ amount, seat }: { amount: number; seat: Seat }) {
  if (amount <= 0) return <span className="h-5" />;
  return (
    <span className="flex h-5 items-center gap-1.5">
      <span
        aria-hidden
        className="block size-3.5 rounded-full border-2 border-[var(--ink)]"
        style={{ backgroundColor: seatColor(seat) }}
      />
      <span className="tabular text-sm font-medium">{amount}</span>
    </span>
  );
}

function DealerButton() {
  return (
    <span
      title="Dealer"
      className="grid size-5 shrink-0 place-items-center rounded-full border-2 border-[var(--ink)] bg-[var(--card)] text-[0.6rem] font-bold leading-none"
    >
      D
    </span>
  );
}

function Kbd({ children }: { children: React.ReactNode }) {
  return (
    <kbd className="tabular inline-block min-w-[1.4em] border-2 border-b-[3px] border-[var(--ink)] bg-[var(--card)] px-1 text-center text-[0.65rem] font-semibold leading-[1.3]">
      {children}
    </kbd>
  );
}

export default function PokerBoard({
  view,
  seat,
  isMyTurn,
  result,
  players,
  sendMove,
  error,
}: BoardProps<PokerView>) {
  const n = view.players;
  const name = (s: Seat) => players[s]?.name ?? `Seat ${s + 1}`;
  const options = useMemo(() => optionsFor(view, seat), [view, seat]);
  const canAct = isMyTurn && !result.over && view.toAct === seat;
  const pot = potSize(view);

  /*
    The raise being lined up. Tagged with the hand, street and bet it was set
    against, and read back only while those still hold — so a new bet in front
    of you resets it to the new minimum without an effect having to notice.
  */
  const context = `${view.hand}:${view.street}:${view.toMatch}:${view.bets[seat]}`;
  const [draft, setDraft] = useState<{ context: string; to: number } | null>(null);
  const raiseTo = draft && draft.context === context ? draft.to : options.minTo;
  const clampRaise = (to: number) => Math.max(options.minTo, Math.min(options.maxTo, Math.round(to)));
  const setRaise = (to: number) => setDraft({ context, to: clampRaise(to) });

  const [hint, setHint] = useState<string | null>(null);
  const [showKeys, setShowKeys] = useState(false);

  const presets = [
    { key: "1", label: "Min", to: options.minTo },
    { key: "2", label: "½ pot", to: view.toMatch + Math.round((pot + options.callCost) / 2) },
    { key: "3", label: "Pot", to: view.toMatch + pot + options.callCost },
    { key: "4", label: "All in", to: options.maxTo },
  ];

  function act(move: PokerAction) {
    setHint(null);
    setDraft(null);
    sendMove(move);
  }

  function checkOrCall() {
    act(options.canCheck ? { type: "check" } : { type: "call" });
  }

  function raise(to = raiseTo) {
    if (!options.canRaise) return;
    act({ type: "raise", to: clampRaise(to) });
  }

  /*
    Re-attached after every render, so the handler always closes over the
    current bet and options. Cheap — one listener — and it means nothing here
    can act on a stale amount.
  */
  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      const target = event.target as HTMLElement | null;
      const typing =
        target?.tagName === "INPUT" && (target as HTMLInputElement).type !== "range"
          ? true
          : target?.tagName === "TEXTAREA" || target?.isContentEditable;
      const a = { act, checkOrCall, raise, setRaise, setHint, setShowKeys };
      const key = event.key;

      if (key === "?") {
        a.setShowKeys((v) => !v);
        event.preventDefault();
        return;
      }
      if (!canAct) return;

      // In the amount field only Enter and Escape are ours; the rest is typing.
      if (typing && key !== "Enter" && key !== "Escape") return;

      const step = view.bb * (event.shiftKey ? 5 : 1);
      switch (key.toLowerCase()) {
        case "f":
          if (options.canCheck) {
            a.setHint("Nothing to call — press C to check, or click Fold to fold anyway.");
          } else a.act({ type: "fold" });
          break;
        case "c":
        case "k":
          a.checkOrCall();
          break;
        case "r":
        case "b":
        case "enter":
          if (options.canRaise) a.raise(raiseTo);
          else if (key === "Enter") a.checkOrCall();
          break;
        case "a":
          if (options.canRaise) a.raise(options.maxTo);
          else if (options.callCost > 0) a.act({ type: "call" });
          break;
        case "arrowup":
        case "+":
        case "=":
          if (options.canRaise) a.setRaise(raiseTo + step);
          break;
        case "arrowdown":
        case "-":
        case "_":
          if (options.canRaise) a.setRaise(raiseTo - step);
          break;
        case "escape":
          a.setRaise(options.minTo);
          a.setHint(null);
          (target as HTMLElement | null)?.blur?.();
          break;
        case "1":
        case "2":
        case "3":
        case "4": {
          const preset = presets[Number(key) - 1];
          if (options.canRaise && preset) a.setRaise(preset.to);
          break;
        }
        default:
          return;
      }
      event.preventDefault();
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  // Seats in table order starting from the one after yours, so you always sit
  // at the bottom and play passes left to right across the top.
  const others = Array.from({ length: n - 1 }, (_, i) => (seat + 1 + i) % n);

  const handsLeft = HANDS_PER_LEVEL - ((view.hand - 1) % HANDS_PER_LEVEL);
  const showLast = view.lastHand !== null && view.board.length === 0;

  function seatStatus(s: Seat): string {
    if (!view.dealt[s]) return view.stacks[s] === 0 ? "Out" : "Sitting out";
    if (view.folded[s]) return "Folded";
    if (view.stacks[s] === 0) return "All in";
    if (view.toAct === s) return "To act";
    return "";
  }

  const ticker = view.log.slice(-4).map((line) => line.replace(/\{(\d)\}/g, (_, d) => name(Number(d))));

  return (
    <div className="mx-auto w-full max-w-[40rem]">
      <div className="mb-2 flex flex-wrap items-end justify-between gap-2">
        <Eyebrow>
          Hand <span className="tabular">{view.hand}</span> · Blinds{" "}
          <span className="tabular">
            {view.sb}/{view.bb}
          </span>
        </Eyebrow>
        <Eyebrow>
          {handsLeft === 1 ? "Blinds rise next hand" : `Blinds rise in ${handsLeft} hands`}
        </Eyebrow>
      </div>

      {/* Everyone else, across the top. */}
      <div className={`grid gap-2 ${others.length === 1 ? "grid-cols-1" : others.length === 2 ? "grid-cols-2" : "grid-cols-3"}`}>
        {others.map((s) => {
          const status = seatStatus(s);
          const toAct = view.toAct === s && !result.over;
          return (
            <Panel
              key={s}
              className="p-2.5"
              style={{ boxShadow: toAct ? "inset 0 0 0 3px var(--accent)" : undefined }}
            >
              <div className="flex items-center gap-2">
                <SeatMark seat={s} size={10} />
                <span className="min-w-0 flex-1 truncate text-sm font-medium">{name(s)}</span>
                {view.button === s ? <DealerButton /> : null}
              </div>
              <div className="mt-1.5 flex items-center justify-between gap-2">
                <span className="tabular text-sm">{view.stacks[s]}</span>
                <Eyebrow className="text-[0.6rem]">{status}</Eyebrow>
              </div>
              <div className="mt-2 flex items-center justify-between gap-2">
                <span className="flex gap-1">
                  {view.holes[s].map((c, i) => (
                    <Card key={i} card={c} size="sm" dim={view.folded[s]} />
                  ))}
                </span>
                <Bet amount={view.bets[s]} seat={s} />
              </div>
            </Panel>
          );
        })}
      </div>

      {/* The table: the board, the pot, and what just happened. */}
      <Panel className="block-shadow mt-3 p-4">
        <div className="flex items-center justify-between gap-3">
          <Eyebrow className="text-[var(--ink)]">{view.street}</Eyebrow>
          <span className="flex items-center gap-2">
            <Eyebrow>Pot</Eyebrow>
            <span className="tabular text-lg font-medium leading-none">{pot}</span>
          </span>
        </div>
        <div className="mt-3 flex justify-center gap-1.5 sm:gap-2">
          {Array.from({ length: 5 }, (_, i) =>
            view.board[i] !== undefined ? (
              <Card key={`${view.hand}-${i}`} card={view.board[i]} size="lg" />
            ) : (
              <EmptySlot key={i} size="lg" />
            )
          )}
        </div>

        {showLast && view.lastHand ? (
          <div className="mt-4 border-t-2 border-[var(--ink)] pt-3 text-sm">
            <Eyebrow>Last hand</Eyebrow>
            <p className="mt-1">
              {view.lastHand.won
                .map((w) => `${name(w.seat)} won ${w.amount}${w.hand ? ` with ${w.hand.toLowerCase()}` : ""}`)
                .join(" · ")}
            </p>
            {view.lastHand.shown.length > 0 ? (
              <div className="mt-2 flex flex-wrap gap-x-5 gap-y-2">
                {view.lastHand.shown.map((sh) => (
                  <span key={sh.seat} className="flex items-center gap-1.5">
                    <SeatMark seat={sh.seat} size={9} />
                    {sh.cards.map((c) => (
                      <Card key={c} card={c} size="sm" />
                    ))}
                  </span>
                ))}
                <span className="flex items-center gap-1">
                  <Eyebrow className="mr-1">Board</Eyebrow>
                  {view.lastHand.board.map((c) => (
                    <Card key={c} card={c} size="sm" />
                  ))}
                </span>
              </div>
            ) : null}
          </div>
        ) : null}

        {ticker.length > 0 ? (
          <ul className="mt-3 border-t-2 border-[var(--faint)] pt-2 text-xs text-[var(--muted)]">
            {ticker.map((line, i) => (
              <li key={`${view.hand}-${view.log.length}-${i}`} className={i === ticker.length - 1 ? "text-[var(--ink)]" : ""}>
                {line}
              </li>
            ))}
          </ul>
        ) : null}
      </Panel>

      {/* You. */}
      <Panel
        className="mt-3 p-3"
        style={{ boxShadow: canAct ? "inset 0 0 0 3px var(--accent)" : undefined }}
      >
        <div className="flex items-center gap-3">
          <span className="flex gap-1.5">
            {view.holes[seat].length > 0 ? (
              view.holes[seat].map((c) => <Card key={`${view.hand}-${c}`} card={c} size="lg" dim={view.folded[seat]} />)
            ) : (
              <Eyebrow>Out of chips</Eyebrow>
            )}
          </span>
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2">
              <SeatMark seat={seat} size={10} />
              <span className="truncate text-sm font-medium">{name(seat)}</span>
              {view.button === seat ? <DealerButton /> : null}
            </div>
            <div className="mt-1 flex items-center gap-3">
              <span className="tabular text-lg leading-none">{view.stacks[seat]}</span>
              <Eyebrow className="text-[0.6rem]">{seatStatus(seat)}</Eyebrow>
            </div>
          </div>
          <Bet amount={view.bets[seat]} seat={seat} />
        </div>

        {canAct ? (
          <div className="mt-3 border-t-2 border-[var(--ink)] pt-3">
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => act({ type: "fold" })}
                className="press flex-1 border-2 border-[var(--ink)] bg-[var(--card)] px-3 py-2 text-sm font-medium hover:bg-[var(--faint)]"
              >
                Fold <Kbd>F</Kbd>
              </button>
              <button
                type="button"
                onClick={checkOrCall}
                className="press flex-1 border-2 border-[var(--ink)] bg-[var(--card)] px-3 py-2 text-sm font-medium hover:bg-[var(--accent-soft)]"
              >
                {options.canCheck
                  ? "Check"
                  : `Call ${options.callCost}${options.callCost >= view.stacks[seat] ? " (all in)" : ""}`}{" "}
                <Kbd>C</Kbd>
              </button>
              {options.canRaise ? (
                <button
                  type="button"
                  onClick={() => raise()}
                  className="press flex-1 border-2 border-[var(--ink)] bg-[var(--accent)] px-3 py-2 text-sm font-semibold"
                >
                  {raiseTo >= options.maxTo ? "All in" : view.toMatch === 0 ? "Bet" : "Raise to"}{" "}
                  <span className="tabular">{raiseTo}</span> <Kbd>R</Kbd>
                </button>
              ) : null}
            </div>

            {options.canRaise ? (
              <div className="mt-3">
                <div className="flex items-center gap-3">
                  <input
                    type="range"
                    aria-label="Raise amount"
                    min={options.minTo}
                    max={options.maxTo}
                    step={1}
                    value={raiseTo}
                    onChange={(e) => setRaise(Number(e.target.value))}
                    className="flex-1 accent-[var(--ink)]"
                  />
                  <input
                    type="number"
                    aria-label="Raise to"
                    min={options.minTo}
                    max={options.maxTo}
                    value={raiseTo}
                    onChange={(e) => setRaise(Number(e.target.value))}
                    className="tabular w-24 border-2 border-[var(--ink)] bg-[var(--card)] px-2 py-1 text-sm"
                  />
                </div>
                <div className="mt-2 flex flex-wrap gap-1.5">
                  {presets.map((p) => (
                    <button
                      key={p.key}
                      type="button"
                      onClick={() => setRaise(p.to)}
                      className={`eyebrow press flex items-center gap-1.5 border-2 border-[var(--ink)] px-2 py-1 text-[var(--ink)] ${
                        clampRaise(p.to) === raiseTo ? "bg-[var(--accent-soft)]" : "bg-[var(--card)] hover:bg-[var(--accent-soft)]"
                      }`}
                    >
                      {p.label} <Kbd>{p.key}</Kbd>
                    </button>
                  ))}
                </div>
              </div>
            ) : null}
          </div>
        ) : null}
      </Panel>

      {hint ? (
        <div className="mt-2">
          <StatusLine tone="active">{hint}</StatusLine>
        </div>
      ) : null}

      <div className="mt-3 text-xs text-[var(--muted)]">
        <button
          type="button"
          onClick={() => setShowKeys((v) => !v)}
          className="eyebrow flex items-center gap-1.5 hover:text-[var(--ink)]"
        >
          Keyboard <Kbd>?</Kbd>
        </button>
        {showKeys ? (
          <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1.5">
            <dt><Kbd>F</Kbd></dt><dd>Fold — asks you to check instead when there is nothing to call</dd>
            <dt><Kbd>C</Kbd> <Kbd>K</Kbd></dt><dd>Check, or call</dd>
            <dt><Kbd>R</Kbd> <Kbd>B</Kbd> <Kbd>Enter</Kbd></dt><dd>Bet or raise the amount shown</dd>
            <dt><Kbd>↑</Kbd> <Kbd>↓</Kbd></dt><dd>Raise amount up or down a big blind — hold <Kbd>Shift</Kbd> for five</dd>
            <dt><Kbd>1</Kbd>–<Kbd>4</Kbd></dt><dd>Set the raise to min, half pot, pot, or all in</dd>
            <dt><Kbd>A</Kbd></dt><dd>All in</dd>
            <dt><Kbd>Esc</Kbd></dt><dd>Reset the raise to the minimum</dd>
          </dl>
        ) : null}
      </div>

      {error ? (
        <div className="mt-2">
          <StatusLine tone="error">{error}</StatusLine>
        </div>
      ) : null}
    </div>
  );
}
