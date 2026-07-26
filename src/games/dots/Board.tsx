"use client";

import type { CSSProperties } from "react";
import type { BoardProps, PlayerIndex } from "@/games/types";
import { seatColor, seatColorSoft } from "@/games/types";
import { Eyebrow, Panel, SeatMark, StatusLine } from "@/components/ui";
import type { DotsState } from "./engine";
import { DB_BOXES, DB_DOTS } from "./engine";

/*
  Dots & Boxes.

  Geometry is entirely percentage-based so the board is one square that scales
  from a 360px phone to a desktop panel without a single fixed dimension.

  Everything is laid out on a 0..100 grid where dot (r, c) sits at
  (c * GAP, r * GAP). Hit targets are far larger than the hairline they draw —
  that is the whole usability story of this game — so each button is sized
  HIT_LONG x HIT_SHORT and the line itself overhangs the button to reach dot to
  dot. Targets are inset from the dots by exactly half of HIT_SHORT, which means
  no two neighbouring targets ever overlap.

  Colour follows the house rule: seats are red and blue, and yellow is never a
  player — it is only ever the affordance, here the line you are about to draw.
*/

/** Percent of the board between two adjacent dots. */
const GAP = 100 / (DB_DOTS - 1); // 25
/** Hit target size along the edge, and across it. */
const HIT_LONG = 14;
const HIT_SHORT = 10;
/** Inset that keeps a target clear of the perpendicular targets at each dot. */
const HIT_INSET = (GAP - HIT_LONG) / 2;
/** The drawn line spans dot to dot, so it overhangs its own button. */
const BAR_LEN = (GAP / HIT_LONG) * 100;
const BAR_OFF = (100 - BAR_LEN) / 2;

/** Percent of the board taken by one dot in the lattice. */
const DOT_SIZE = "1.8%";
/** Percent inset of a claimed box's tint from the dot lines around it. */
const BOX_INSET = 1.5;

const COLOR_WORD: [string, string] = ["Red", "Blue"];

export default function DotsBoard({
  view,
  seat,
  isMyTurn,
  result,
  players,
  presence,
  sendMove,
  error,
}: BoardProps<DotsState>) {
  const oppSeat: PlayerIndex = seat === 0 ? 1 : 0;

  const nameOf = (n: PlayerIndex) => players[n]?.name?.trim() || COLOR_WORD[n];
  const claimedBoxes = new Set(view.lastClaimed);
  const remaining = DB_BOXES * DB_BOXES - view.scores[0] - view.scores[1];

  function play(type: "h" | "v", r: number, c: number) {
    if (!isMyTurn || result.over) return;
    const index = type === "h" ? r * DB_BOXES + c : r * DB_DOTS + c;
    // The server is authoritative; this only avoids obviously wasted round trips.
    if ((type === "h" ? view.h : view.v)[index] !== null) return;
    sendMove({ type, r, c });
  }

  function edge(type: "h" | "v", r: number, c: number) {
    const isH = type === "h";
    const index = isH ? r * DB_BOXES + c : r * DB_DOTS + c;
    const drawnBy = (isH ? view.h : view.v)[index];
    const isLast = view.lastMove?.type === type && view.lastMove.index === index;
    const playable = drawnBy === null && isMyTurn && !result.over;

    const from = `row ${r + 1} column ${c + 1}`;
    const to = isH ? `row ${r + 1} column ${c + 2}` : `row ${r + 2} column ${c + 1}`;
    const label =
      drawnBy === null
        ? `Draw line between ${from} and ${to}`
        : `Line between ${from} and ${to}, drawn by ${nameOf(drawnBy)}`;

    const box = isH
      ? {
          left: `${c * GAP + HIT_INSET}%`,
          top: `${r * GAP - HIT_SHORT / 2}%`,
          width: `${HIT_LONG}%`,
          height: `${HIT_SHORT}%`,
        }
      : {
          left: `${c * GAP - HIT_SHORT / 2}%`,
          top: `${r * GAP + HIT_INSET}%`,
          width: `${HIT_SHORT}%`,
          height: `${HIT_LONG}%`,
        };

    const bar = isH
      ? { left: `${BAR_OFF}%`, width: `${BAR_LEN}%`, top: "50%", transform: "translateY(-50%)" }
      : { top: `${BAR_OFF}%`, height: `${BAR_LEN}%`, left: "50%", transform: "translateX(-50%)" };

    const thin = isH ? "h-[2px]" : "w-[2px]";
    const thick = isH ? "h-[4px]" : "w-[4px]";
    const grow = isH
      ? "group-hover:h-[4px] group-focus-visible:h-[4px]"
      : "group-hover:w-[4px] group-focus-visible:w-[4px]";

    let barClass: string;
    let barStyle: CSSProperties;

    if (drawnBy !== null) {
      // Drawn lines are the drawing seat's colour; the newest one carries a flat
      // yellow keyline so "what just happened" is always the yellow thing.
      barClass = `pointer-events-none absolute ${thick}${isLast ? " animate-flash" : ""}`;
      barStyle = {
        ...bar,
        backgroundColor: seatColor(drawnBy),
        boxShadow: isLast ? "0 0 0 2px var(--accent)" : undefined,
      };
    } else if (playable) {
      // The preview is yellow, not your seat colour — yellow is the affordance.
      barClass =
        `pointer-events-none absolute bg-[var(--faint)] ${thin} ${grow} ` +
        "transition-all duration-150 group-hover:bg-[var(--accent)] " +
        "group-focus-visible:bg-[var(--accent)]";
      barStyle = bar;
    } else {
      barClass = `pointer-events-none absolute bg-[var(--faint)] ${thin}`;
      barStyle = bar;
    }

    return (
      <button
        key={`${type}-${index}`}
        type="button"
        aria-label={label}
        aria-disabled={drawnBy === null && !playable ? true : undefined}
        disabled={drawnBy !== null}
        onClick={() => play(type, r, c)}
        style={box}
        className={`group absolute overflow-visible ${
          playable ? "cursor-pointer" : "cursor-default"
        }`}
      >
        <span aria-hidden className={barClass} style={barStyle} />
      </button>
    );
  }

  // ---- status -------------------------------------------------------------

  let status: string;
  let tone: "idle" | "active" | "good" = "idle";

  if (result.over) {
    status = `Final — ${nameOf(0)} ${view.scores[0]}, ${nameOf(1)} ${view.scores[1]}`;
  } else if (view.lastClaimed.length > 0) {
    const n = view.lastClaimed.length;
    const what = n === 1 ? "a box" : `${n} boxes`;
    const who = view.turn === seat ? "You closed" : `${nameOf(view.turn)} closed`;
    status = `${who} ${what} — going again`;
    tone = "good";
  } else if (isMyTurn) {
    status = "Your line — draw any open edge";
    tone = "active";
  } else if (!presence[oppSeat]) {
    status = `Waiting for ${nameOf(oppSeat)} to reconnect…`;
  } else {
    status = `${nameOf(oppSeat)} is drawing…`;
  }

  return (
    <div className="mx-auto flex w-full max-w-[30rem] flex-col gap-3">
      {/* Scoreboard. Boxes, not lines, are what you are counting. */}
      <Panel className="block-shadow-sm flex items-center justify-between gap-3 px-3 py-2">
        {([0, 1] as const).map((n) => (
          <div
            key={n}
            className={`flex min-w-0 items-center gap-2 ${
              n === 1 ? "flex-row-reverse text-right" : ""
            }`}
          >
            <SeatMark seat={n} size={12} />
            <div className="min-w-0">
              <Eyebrow className="truncate leading-tight">
                {nameOf(n)}
                {n === seat ? " (you)" : ""}
              </Eyebrow>
              <div className="tabular text-xl leading-none" style={{ color: seatColor(n) }}>
                {view.scores[n]}
              </div>
            </div>
          </div>
        ))}
        <Eyebrow className="shrink-0 text-center">
          <span className="tabular">{remaining}</span> left
        </Eyebrow>
      </Panel>

      <Panel inset className="p-2 sm:p-3">
        <div className="relative aspect-square w-full p-[8%]">
          <div
            className="relative h-full w-full"
            role="group"
            aria-label={`Dots and Boxes, ${DB_DOTS} by ${DB_DOTS} dots`}
          >
            {/* Claimed boxes sit under the lines. */}
            {view.owner.map((o, i) => {
              const br = Math.floor(i / DB_BOXES);
              const bc = i % DB_BOXES;
              return (
                <div
                  key={`box-${i}`}
                  aria-hidden
                  className="pointer-events-none absolute"
                  style={{
                    left: `${bc * GAP + BOX_INSET}%`,
                    top: `${br * GAP + BOX_INSET}%`,
                    width: `${GAP - BOX_INSET * 2}%`,
                    height: `${GAP - BOX_INSET * 2}%`,
                  }}
                >
                  {o !== null ? (
                    <div
                      className={`flex h-full w-full items-center justify-center ${
                        claimedBoxes.has(i) ? "animate-pop" : ""
                      }`}
                      style={{ backgroundColor: seatColorSoft(o) }}
                    >
                      {/* The owner's token, keylined in black so it holds its
                          edge against the soft tint of its own box. */}
                      <span
                        className="block rounded-full"
                        style={{
                          width: "36%",
                          aspectRatio: "1",
                          backgroundColor: seatColor(o),
                          boxShadow: "inset 0 0 0 1px var(--ink)",
                        }}
                      />
                    </div>
                  ) : null}
                </div>
              );
            })}

            {/* Dots — the fixed lattice everything hangs off. Black, square. */}
            {Array.from({ length: DB_DOTS * DB_DOTS }, (_, i) => {
              const r = Math.floor(i / DB_DOTS);
              const c = i % DB_DOTS;
              return (
                <span
                  key={`dot-${i}`}
                  aria-hidden
                  className="pointer-events-none absolute -translate-x-1/2 -translate-y-1/2 bg-[var(--ink)]"
                  style={{
                    left: `${c * GAP}%`,
                    top: `${r * GAP}%`,
                    width: DOT_SIZE,
                    aspectRatio: "1",
                  }}
                />
              );
            })}

            {/* Horizontal edges: dot (r, c) to dot (r, c + 1). */}
            {Array.from({ length: DB_DOTS * DB_BOXES }, (_, i) =>
              edge("h", Math.floor(i / DB_BOXES), i % DB_BOXES)
            )}

            {/* Vertical edges: dot (r, c) to dot (r + 1, c). */}
            {Array.from({ length: DB_BOXES * DB_DOTS }, (_, i) =>
              edge("v", Math.floor(i / DB_DOTS), i % DB_DOTS)
            )}
          </div>
        </div>
      </Panel>

      <StatusLine tone={tone}>{status}</StatusLine>
      {error ? <StatusLine tone="error">{error}</StatusLine> : null}
    </div>
  );
}
