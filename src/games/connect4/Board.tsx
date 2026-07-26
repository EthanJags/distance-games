"use client";

import { useMemo, useState } from "react";
import { Eyebrow, Panel, SeatMark, StatusLine } from "@/components/ui";
import type { BoardProps } from "@/games/types";
import { seatColor, seatColorSoft } from "@/games/types";
import type { Connect4State } from "./engine";
import { C4_COLS, C4_ROWS } from "./engine";

const COLS = Array.from({ length: C4_COLS }, (_, c) => c);
const ROWS = Array.from({ length: C4_ROWS }, (_, r) => r);

/**
 * Connect Four. The server owns the board: this renders `view`, sends
 * `{ col }`, and waits. The only local state is which column the pointer or
 * keyboard focus is on, so we can show a ghost disc where it would land.
 *
 * Drawn as a printed chart: paper cells ruled apart by 2px black lines. Discs
 * carry both channels of identity — seat colour and seat shape, so a square is
 * always seat 0 and a circle always seat 1, even in greyscale.
 */
export default function Connect4Board({
  view,
  seat,
  isMyTurn,
  result,
  sendMove,
  error,
}: BoardProps<Connect4State>) {
  const [hoverCol, setHoverCol] = useState<number | null>(null);
  const { board, winningLine, lastMove, moveCount } = view;

  const winSet = useMemo(() => new Set(winningLine ?? []), [winningLine]);

  /** Board index a disc would fall to in each column, or -1 when full. */
  const landings = useMemo(
    () =>
      COLS.map((c) => {
        for (let r = C4_ROWS - 1; r >= 0; r--) {
          const i = r * C4_COLS + c;
          if (board[i] === null) return i;
        }
        return -1;
      }),
    [board],
  );

  const canPlay = isMyTurn && !result.over;
  const ghostIndex = canPlay && hoverCol !== null ? landings[hoverCol] : -1;

  return (
    <div className="mx-auto w-full max-w-[34rem]">
      <Panel className="block-shadow p-2 sm:p-3">
        {/*
          The recessed chart. The grid's own gaps are the black rules: cells sit
          on paper, the container behind them is ink. Clipped so dropping discs
          enter from the edge.
        */}
        <div className="frame-sunken overflow-hidden">
          <div className="grid grid-cols-7 gap-[2px] bg-[var(--ink)]">
            {COLS.map((c) => {
              const full = landings[c] === -1;
              const disabled = !canPlay || full;
              const armed = canPlay && !full && hoverCol === c;

              return (
                <button
                  key={c}
                  type="button"
                  disabled={disabled}
                  aria-label={
                    full ? `Column ${c + 1} is full` : `Drop in column ${c + 1}`
                  }
                  onClick={() => sendMove({ col: c })}
                  onPointerEnter={() => setHoverCol(c)}
                  onPointerLeave={() => setHoverCol((h) => (h === c ? null : h))}
                  onFocus={() => setHoverCol(c)}
                  onBlur={() => setHoverCol((h) => (h === c ? null : h))}
                  className={`flex flex-col gap-[2px] bg-[var(--ink)] focus-visible:[outline-offset:-3px] ${
                    disabled ? "cursor-default" : "cursor-pointer"
                  }`}
                >
                  {ROWS.map((r) => {
                    const idx = r * C4_COLS + c;
                    const cell = board[idx];
                    const isWinner = winSet.has(idx);
                    const dimmed = winningLine !== null && !isWinner;

                    return (
                      <span
                        key={idx}
                        className={`relative block aspect-square w-full transition-colors ${
                          idx === lastMove ? "animate-mark" : ""
                        }`}
                        style={{
                          backgroundColor: armed
                            ? "var(--accent-soft)"
                            : "var(--paper)",
                        }}
                      >
                        {/*
                          Ghost: a pure hover affordance, never an optimistic
                          disc — so it is yellow, the affordance colour, and not
                          the seat's.
                        */}
                        {idx === ghostIndex ? (
                          <span
                            aria-hidden
                            className="absolute inset-[12%] rounded-full"
                            style={{
                              backgroundColor: "var(--accent-soft)",
                              boxShadow: "inset 0 0 0 2px var(--accent)",
                            }}
                          />
                        ) : null}

                        {cell !== null ? (
                          // Keyed by cell + owner so only genuinely new discs mount and drop.
                          <span
                            key={`${idx}-${cell}`}
                            className={`absolute inset-0 block ${
                              idx === lastMove ? "animate-drop" : ""
                            }`}
                          >
                            {/*
                              Both seats are discs here. Connect Four's pieces
                              are round objects that fall — a square sliding down
                              a column reads as a bug, so this game drops the
                              shape channel and leans on colour alone. The seat
                              marks on the chips above the board still carry it.
                              Losing lines go pale rather than transparent.
                            */}
                            <span
                              className={`absolute inset-[12%] block rounded-full ${
                                isWinner ? "animate-flash" : ""
                              }`}
                              style={{
                                backgroundColor: dimmed
                                  ? seatColorSoft(cell)
                                  : seatColor(cell),
                                boxShadow: `inset 0 0 0 ${isWinner ? 3 : 2}px var(--ink)`,
                              }}
                            />
                          </span>
                        ) : null}
                      </span>
                    );
                  })}
                </button>
              );
            })}
          </div>

          {/* Column labels, ruled off as the chart's own footer row. */}
          <div
            className="grid grid-cols-7 gap-[2px] border-t-2 border-[var(--ink)] bg-[var(--ink)]"
            aria-hidden
          >
            {COLS.map((c) => {
              const lit = canPlay && hoverCol === c;
              return (
                <span
                  key={c}
                  className="tabular block py-1 text-center text-[0.625rem] leading-none transition-colors"
                  style={{
                    backgroundColor: lit ? "var(--accent)" : "var(--paper)",
                    color: lit ? "var(--ink)" : "var(--muted)",
                  }}
                >
                  {c + 1}
                </span>
              );
            })}
          </div>
        </div>
      </Panel>

      <div className="mt-3 flex items-center justify-between gap-3">
        <Eyebrow>
          Move <span className="tabular">{moveCount}</span>
        </Eyebrow>
        <div className="flex items-center gap-2">
          {canPlay ? <SeatMark seat={seat} size={9} /> : null}
          <Eyebrow>
            {result.over
              ? "Board closed"
              : canPlay
                ? "Pick a column"
                : "Opponent to drop"}
          </Eyebrow>
        </div>
      </div>

      {error ? (
        <div className="mt-2">
          <StatusLine tone="error">{error}</StatusLine>
        </div>
      ) : null}
    </div>
  );
}
