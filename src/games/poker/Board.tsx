"use client";

import { useEffect, useMemo, useState, type ReactNode } from "react";
import { Eyebrow, Panel, SeatMark, StatusLine } from "@/components/ui";
import type { BoardProps, Seat } from "@/games/types";
import { seatColor } from "@/games/types";
import { RANKS, bestScore, describeScore, rankOf, suitOf } from "./cards";
import { HANDS_PER_LEVEL, optionsFor, potSize, type PokerAction, type PokerView } from "./engine";

/*
  Poker, at one table drawn in the house system.

  The table is a single surface: everyone else across the top, the board and
  pot in the middle, you at the bottom, and the action bar under you, pinned
  to the bottom of the screen while it is your turn so a phone never has to
  scroll to act.

  Red is seat 0 and nothing else, so the suits cannot be red and black. They
  are all ink instead, and carried by weight the way chess carries its sides:
  spades and clubs solid, hearts and diamonds hollow. Four shapes, two fills —
  either alone tells a flush apart.

  Yellow is the affordance, as everywhere: whose action it is, and the raise
  you are about to make. Chips and the dealer button are round, because they
  are round objects; everything else is square.

  Every action is on the keyboard. The bindings sit on the buttons so nobody
  has to discover them, and a seat that can check is never folded by a stray
  F — the key asks for a check instead.
*/

const SUIT_GLYPH = ["♠", "♡", "♢", "♣"];
const SUIT_NAME = ["spades", "hearts", "diamonds", "clubs"];
const SUIT_FONT = '"Segoe UI Symbol", "Noto Sans Symbols 2", "DejaVu Sans", serif';

type CardSize = "xs" | "sm" | "md" | "lg";

const CARD_BOX: Record<CardSize, string> = {
  xs: "h-[2.1rem] w-[1.5rem]",
  sm: "h-[2.75rem] w-[1.95rem]",
  md: "h-[3.9rem] w-[2.8rem]",
  lg: "h-[4.3rem] w-[3.1rem] sm:h-[5rem] sm:w-[3.6rem]",
};

/** A playing card: corner index top-left and bottom-right, the suit large in the middle. */
function Card({ card, size = "md", dim = false }: { card: number; size?: CardSize; dim?: boolean }) {
  const box = CARD_BOX[size];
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
          opacity: dim ? 0.35 : 1,
        }}
      />
    );
  }
  const rank = RANKS[rankOf(card)];
  const label = rank === "T" ? "10" : rank;
  const suit = SUIT_GLYPH[suitOf(card)];
  const small = size === "xs" || size === "sm";
  const index = small ? "text-[0.7rem]" : size === "md" ? "text-[0.8rem]" : "text-[0.85rem] sm:text-[0.95rem]";
  const pip = size === "md" ? "text-[1.35rem]" : "text-[1.5rem] sm:text-[1.8rem]";
  return (
    <span
      aria-label={`${label} of ${SUIT_NAME[suitOf(card)]}`}
      className={`${box} animate-pop relative block shrink-0 border-2 border-[var(--ink)] bg-[var(--card)] font-semibold leading-none`}
      style={{ opacity: dim ? 0.35 : 1 }}
    >
      <span
        aria-hidden
        className={`absolute left-[0.2rem] top-[0.2rem] flex flex-col items-center ${index} ${small ? "gap-[0.1rem]" : ""}`}
      >
        <span className="tabular tracking-tighter">{label}</span>
        <span style={{ fontFamily: SUIT_FONT }}>{suit}</span>
      </span>
      {small ? null : (
        <>
          <span
            aria-hidden
            className={`absolute inset-0 grid place-items-center ${pip}`}
            style={{ fontFamily: SUIT_FONT }}
          >
            {suit}
          </span>
          <span
            aria-hidden
            className={`absolute bottom-[0.2rem] right-[0.2rem] flex rotate-180 flex-col items-center ${index}`}
          >
            <span className="tabular tracking-tighter">{label}</span>
            <span style={{ fontFamily: SUIT_FONT }}>{suit}</span>
          </span>
        </>
      )}
    </span>
  );
}

function EmptySlot({ size = "lg" }: { size?: CardSize }) {
  return <span aria-hidden className={`${CARD_BOX[size]} block shrink-0 border-2 border-dashed border-[var(--faint)]`} />;
}

/** Chips in front of a seat: what they have put in this street. */
function Bet({ amount, seat }: { amount: number; seat: Seat }) {
  if (amount <= 0) return null;
  return (
    <span className="flex items-center gap-1.5" title="Bet this street">
      <span aria-hidden className="relative block h-4 w-4">
        <span
          className="absolute left-0 top-[3px] block size-3.5 rounded-full border-2 border-[var(--ink)]"
          style={{ backgroundColor: seatColor(seat) }}
        />
        <span
          className="absolute left-0 top-0 block size-3.5 rounded-full border-2 border-[var(--ink)]"
          style={{ backgroundColor: seatColor(seat) }}
        />
      </span>
      <span className="tabular text-sm font-semibold">{amount}</span>
    </span>
  );
}

/** Dealer button, small blind, big blind. The dealer button is round because it is a button. */
function Positions({ view, seat }: { view: PokerView; seat: Seat }) {
  if (!view.dealt[seat]) return null;
  const tags: ReactNode[] = [];
  if (view.button === seat)
    tags.push(
      <span
        key="d"
        title="Dealer"
        className="grid size-5 shrink-0 place-items-center rounded-full border-2 border-[var(--ink)] bg-[var(--card)] text-[0.6rem] font-bold leading-none"
      >
        D
      </span>
    );
  // Heads-up the button posts the small blind; the D already says where it is.
  if (view.sbSeat === seat && view.button !== seat)
    tags.push(
      <span key="sb" title="Small blind" className="eyebrow border-2 border-[var(--ink)] px-1 text-[0.55rem] leading-[1.35] text-[var(--ink)]">
        SB
      </span>
    );
  if (view.bbSeat === seat)
    tags.push(
      <span key="bb" title="Big blind" className="eyebrow border-2 border-[var(--ink)] px-1 text-[0.55rem] leading-[1.35] text-[var(--ink)]">
        BB
      </span>
    );
  if (tags.length === 0) return null;
  return <span className="flex shrink-0 items-center gap-1">{tags}</span>;
}

/** What a seat last did this street, as a tag. Folds fade; raises and all-ins stand out. */
function ActionTag({ text }: { text: string | null | undefined }) {
  if (!text) return null;
  const loud = text.startsWith("Raise") || text.startsWith("Bet") || text === "All in";
  const quiet = text === "Fold";
  return (
    <span
      className={`eyebrow animate-pop inline-block border-2 px-1.5 text-[0.6rem] leading-[1.5] ${
        loud
          ? "border-[var(--ink)] bg-[var(--ink)] text-[var(--paper)]"
          : quiet
            ? "border-[var(--faint)] text-[var(--muted)]"
            : "border-[var(--ink)] text-[var(--ink)]"
      }`}
    >
      {text}
    </span>
  );
}

function Kbd({ children }: { children: ReactNode }) {
  return (
    <kbd className="tabular inline-block min-w-[1.4em] border-2 border-b-[3px] border-[var(--ink)] bg-[var(--card)] px-1 text-center text-[0.65rem] font-semibold leading-[1.3] text-[var(--ink)]">
      {children}
    </kbd>
  );
}

/** What your two cards make with the board — "Two pair" — or, before the flop, a pocket pair. */
function handLabel(hole: number[], board: number[]): string | null {
  if (hole.length < 2 || hole.some((c) => c < 0)) return null;
  if (board.length >= 3) return describeScore(bestScore([...hole, ...board]));
  if (rankOf(hole[0]) === rankOf(hole[1])) return "Pocket pair";
  return null;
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
  const lastAction = view.lastAction ?? [];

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
  const showLast = view.lastHand !== null && view.board.length === 0 && !result.over;
  const myHole = view.holes[seat] ?? [];
  const myHand = view.folded[seat] ? null : handLabel(myHole, view.board);

  function seatStatus(s: Seat): string {
    if (!view.dealt[s]) return view.stacks[s] === 0 ? "Out" : "Sitting out";
    if (view.folded[s]) return "Folded";
    if (view.stacks[s] === 0) return "All in";
    return "";
  }

  // Your own lines read "You raise to 80", not "Ada raises to 80".
  const ticker = view.log.slice(-3).map((line) =>
    line
      .replace(new RegExp(`\\{${seat}\\} (folds|checks|calls|bets|raises)`), (_, verb: string) => `You ${verb.slice(0, -1)}`)
      .replace(/\{(\d)\}/g, (_, d) => name(Number(d)))
  );
  const callLabel = options.canCheck
    ? "Check"
    : `Call ${options.callCost}${options.callCost >= view.stacks[seat] ? " · all in" : ""}`;

  return (
    <div className="mx-auto w-full max-w-[42rem]">
      <div className="mb-2 flex flex-wrap items-end justify-between gap-2">
        <Eyebrow>
          Hand <span className="tabular">{view.hand}</span> · Blinds{" "}
          <span className="tabular">
            {view.sb}/{view.bb}
          </span>
        </Eyebrow>
        <Eyebrow>{handsLeft === 1 ? "Blinds rise next hand" : `Blinds rise in ${handsLeft} hands`}</Eyebrow>
      </div>

      <Panel className="block-shadow overflow-hidden">
        {/* Everyone else, across the top. */}
        <div
          className={`grid border-b-2 border-[var(--ink)] ${
            others.length === 1 ? "grid-cols-1" : others.length === 2 ? "grid-cols-2" : "grid-cols-3"
          }`}
        >
          {others.map((s, i) => {
            const toAct = view.toAct === s && !result.over;
            const out = !view.dealt[s];
            const status = seatStatus(s);
            return (
              <div
                key={s}
                data-seat={s}
                className={`relative min-w-0 p-2.5 sm:p-3 ${i > 0 ? "border-l-2 border-[var(--ink)]" : ""}`}
                style={{
                  backgroundColor: toAct ? "var(--accent-soft)" : undefined,
                  opacity: out ? 0.5 : 1,
                }}
              >
                {toAct ? <span aria-hidden className="absolute inset-x-0 top-0 h-1 bg-[var(--accent)]" /> : null}
                <div className="flex items-center gap-1.5">
                  <SeatMark seat={s} size={10} />
                  <span className="min-w-0 flex-1 truncate text-sm font-medium">{name(s)}</span>
                  <Positions view={view} seat={s} />
                </div>
                <div className={`mt-2 flex items-center gap-2 ${others.length === 1 ? "" : "flex-wrap"}`}>
                  <span className="flex gap-1">
                    {view.holes[s].map((c, j) => (
                      <Card key={`${view.hand}-${j}-${c}`} card={c} size="sm" dim={view.folded[s]} />
                    ))}
                  </span>
                  <div className="min-w-0">
                    <div className="tabular text-base font-medium leading-tight">{view.stacks[s]}</div>
                    <div className="mt-1 min-h-[1.15rem]">
                      {status && status !== "Folded" ? (
                        <Eyebrow className="text-[0.6rem]">{status}</Eyebrow>
                      ) : (
                        <ActionTag text={toAct ? null : lastAction[s]} />
                      )}
                      {toAct ? <Eyebrow className="text-[0.6rem] text-[var(--ink)]">Thinking…</Eyebrow> : null}
                    </div>
                  </div>
                </div>
                <div className="mt-2 flex h-5 items-center">
                  <Bet amount={view.bets[s]} seat={s} />
                </div>
              </div>
            );
          })}
        </div>

        {/* The middle of the table: the board, the pot, and what just happened. */}
        <div className="px-3 py-3 sm:px-5 sm:py-4">
          <div className="flex items-center justify-between gap-3">
            <Eyebrow className="text-[var(--ink)]">{view.street}</Eyebrow>
            <span className="flex items-baseline gap-2">
              <Eyebrow>Pot</Eyebrow>
              <span className="tabular text-2xl font-semibold leading-none">{pot}</span>
            </span>
          </div>

          {showLast && view.lastHand ? (
            <div className="mt-3 border-2 border-[var(--ink)] bg-[var(--card)] p-3">
              <Eyebrow>Last hand</Eyebrow>
              <ul className="mt-1.5 space-y-1">
                {view.lastHand.won.map((w) => (
                  <li key={w.seat} className="flex items-center gap-2 text-sm">
                    <SeatMark seat={w.seat} size={9} />
                    <span>
                      <span className="font-semibold">{name(w.seat)}</span> won{" "}
                      <span className="tabular font-semibold">{w.amount}</span>
                      {w.hand ? <span className="text-[var(--muted)]"> with {w.hand.toLowerCase()}</span> : null}
                    </span>
                  </li>
                ))}
              </ul>
              {view.lastHand.shown.length > 0 ? (
                <div className="mt-3 flex flex-wrap items-end gap-x-5 gap-y-3">
                  {view.lastHand.shown.map((sh) => (
                    <div key={sh.seat}>
                      <div className="mb-1 flex items-center gap-1.5">
                        <SeatMark seat={sh.seat} size={8} />
                        <span className="text-xs">{sh.hand}</span>
                      </div>
                      <span className="flex gap-1">
                        {sh.cards.map((c) => (
                          <Card key={c} card={c} size="sm" />
                        ))}
                      </span>
                    </div>
                  ))}
                  <div>
                    <Eyebrow className="mb-1 text-[0.6rem]">Board</Eyebrow>
                    <span className="flex gap-1">
                      {view.lastHand.board.map((c) => (
                        <Card key={c} card={c} size="sm" />
                      ))}
                    </span>
                  </div>
                </div>
              ) : null}
            </div>
          ) : (
            <div className="mt-2 flex justify-center gap-1.5 sm:mt-3 sm:gap-2">
              {Array.from({ length: 5 }, (_, i) =>
                view.board[i] !== undefined ? (
                  <Card key={`${view.hand}-${i}`} card={view.board[i]} size="lg" />
                ) : (
                  <EmptySlot key={i} size="lg" />
                )
              )}
            </div>
          )}

          {ticker.length > 0 ? (
            <ul className="mt-2 space-y-0.5 text-xs text-[var(--muted)] sm:mt-3">
              {ticker.map((line, i) => (
                <li
                  key={`${view.hand}-${view.log.length}-${i}`}
                  className={i === ticker.length - 1 ? "text-[var(--ink)]" : "hidden sm:list-item"}
                >
                  {line}
                </li>
              ))}
            </ul>
          ) : null}
        </div>

        {/* You. */}
        <div
          data-seat={seat}
          className="relative border-t-2 border-[var(--ink)] px-3 py-2.5 sm:p-4"
          style={{ backgroundColor: canAct ? "var(--accent-soft)" : undefined }}
        >
          {canAct ? <span aria-hidden className="absolute inset-x-0 top-0 h-1 bg-[var(--accent)]" /> : null}
          <div className="flex items-center gap-3 sm:gap-4">
            <span className="flex gap-1.5">
              {myHole.length > 0 ? (
                myHole.map((c) => <Card key={`${view.hand}-${c}`} card={c} size="lg" dim={view.folded[seat]} />)
              ) : (
                <Eyebrow>Out of chips</Eyebrow>
              )}
            </span>
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-1.5">
                <SeatMark seat={seat} size={10} />
                <span className="truncate text-sm font-medium">{name(seat)}</span>
                <Positions view={view} seat={seat} />
                <span className="ml-auto">
                  <Bet amount={view.bets[seat]} seat={seat} />
                </span>
              </div>
              <div className="tabular mt-1 text-2xl font-semibold leading-none">{view.stacks[seat]}</div>
              <div className="mt-1.5 flex min-h-[1.15rem] flex-wrap items-center gap-2">
                {myHand ? <span className="text-sm font-medium">{myHand}</span> : null}
                {canAct ? (
                  <Eyebrow className="text-[0.6rem] text-[var(--ink)]">Your move</Eyebrow>
                ) : seatStatus(seat) && seatStatus(seat) !== "Folded" ? (
                  <Eyebrow className="text-[0.6rem]">{seatStatus(seat)}</Eyebrow>
                ) : (
                  <ActionTag text={lastAction[seat]} />
                )}
              </div>
            </div>
          </div>
        </div>
      </Panel>

      {/* The action bar: pinned to the bottom of the screen while it is your move. */}
      {canAct ? (
        <div className="sticky bottom-0 z-20 -mx-1 mt-3 px-1 pb-[max(0.5rem,env(safe-area-inset-bottom))] pt-1">
          <Panel className="block-shadow p-2.5 sm:p-3" style={{ boxShadow: "inset 0 0 0 3px var(--accent)" }}>
            {options.canRaise ? (
              <div className="mb-2.5 sm:mb-3">
                <div className="flex flex-wrap gap-1.5">
                  {presets.map((p) => (
                    <button
                      key={p.key}
                      type="button"
                      onClick={() => setRaise(p.to)}
                      className={`eyebrow press flex flex-1 items-center justify-center gap-1.5 border-2 border-[var(--ink)] px-2 py-1 text-[var(--ink)] ${
                        clampRaise(p.to) === raiseTo ? "bg-[var(--accent-soft)]" : "bg-[var(--card)] hover:bg-[var(--accent-soft)]"
                      }`}
                    >
                      {p.label} <span className="hidden sm:inline"><Kbd>{p.key}</Kbd></span>
                    </button>
                  ))}
                </div>
                <div className="mt-2 flex items-center gap-3">
                  <input
                    type="range"
                    aria-label="Raise amount"
                    min={options.minTo}
                    max={options.maxTo}
                    step={1}
                    value={raiseTo}
                    onChange={(e) => setRaise(Number(e.target.value))}
                    className="min-w-0 flex-1 accent-[var(--ink)]"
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
              </div>
            ) : null}
            <div className="grid grid-cols-3 gap-2">
              <button
                type="button"
                onClick={() => act({ type: "fold" })}
                className="press flex items-center justify-center gap-2 border-2 border-[var(--ink)] bg-[var(--card)] px-2 py-2.5 text-sm font-medium hover:bg-[var(--faint)]"
              >
                Fold <span className="hidden sm:inline"><Kbd>F</Kbd></span>
              </button>
              <button
                type="button"
                onClick={checkOrCall}
                className={`press flex items-center justify-center gap-2 border-2 border-[var(--ink)] bg-[var(--card)] px-2 py-2.5 text-sm font-medium hover:bg-[var(--accent-soft)] ${
                  options.canRaise ? "" : "col-span-2"
                }`}
              >
                <span className="tabular">{callLabel}</span> <span className="hidden sm:inline"><Kbd>C</Kbd></span>
              </button>
              {options.canRaise ? (
                <button
                  type="button"
                  onClick={() => raise()}
                  className="press flex items-center justify-center gap-2 border-2 border-[var(--ink)] bg-[var(--accent)] px-2 py-2.5 text-sm font-semibold"
                >
                  <span>
                    {raiseTo >= options.maxTo ? "All in" : view.toMatch === 0 ? "Bet" : "Raise to"}{" "}
                    <span className="tabular">{raiseTo}</span>
                  </span>{" "}
                  <span className="hidden sm:inline"><Kbd>R</Kbd></span>
                </button>
              ) : null}
            </div>
            {hint ? (
              <div className="mt-2">
                <StatusLine tone="active">{hint}</StatusLine>
              </div>
            ) : null}
          </Panel>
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
