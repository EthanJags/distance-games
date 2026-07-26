"use client";

import { useMemo, useState } from "react";
import { Eyebrow, Panel, StatusLine } from "@/components/ui";
import type { BoardProps } from "@/games/types";
import { seatColor } from "@/games/types";
import type { Connect4State } from "./engine";
import { C4_COLS, C4_ROWS } from "./engine";

const COLS = Array.from({ length: C4_COLS }, (_, c) => c);
const ROWS = Array.from({ length: C4_ROWS }, (_, r) => r);

/**
 * Connect Four. The server owns the board: this renders `view`, sends
 * `{ col }`, and waits. The only local state is which column the pointer or
 * keyboard focus is on, so we can show a ghost disc where it would land.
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

  const myColor = seatColor(seat);
  const canPlay = isMyTurn && !result.over;
  const ghostIndex = canPlay && hoverCol !== null ? landings[hoverCol] : -1;

  return (
    <div className="mx-auto w-full max-w-[34rem]">
      <Panel className="p-2 sm:p-3">
        {/* The recessed playing surface. Clipped so dropping discs enter from the edge. */}
        <div className="overflow-hidden rounded-[var(--radius)] bg-[var(--ink-sunken)] p-1.5 sm:p-2">
          <div className="grid grid-cols-7 gap-1 sm:gap-1.5">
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
                  className={`flex flex-col gap-1 rounded-[var(--radius)] p-0.5 transition-colors focus-visible:[outline-offset:-2px] sm:gap-1.5 ${
                    disabled ? "cursor-default" : "cursor-pointer"
                  }`}
                  style={{
                    backgroundColor: armed ? "rgba(53,73,109,0.18)" : "transparent",
                  }}
                >
                  {ROWS.map((r) => {
                    const idx = r * C4_COLS + c;
                    const cell = board[idx];
                    const isWinner = winSet.has(idx);
                    const dimmed = winningLine !== null && !isWinner;

                    return (
                      <span
                        key={idx}
                        className="relative block aspect-square w-full rounded-full bg-[var(--ink)] ring-1 ring-inset ring-[var(--line)]"
                      >
                        {/* Ghost: a pure hover affordance, never an optimistic disc. */}
                        {idx === ghostIndex ? (
                          <span
                            aria-hidden
                            className="absolute inset-[8%] rounded-full"
                            style={{
                              backgroundColor: myColor,
                              opacity: 0.24,
                              boxShadow: `inset 0 0 0 1px ${myColor}`,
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
                            <span
                              className={`absolute inset-[8%] block rounded-full ${
                                isWinner ? "animate-flash" : ""
                              }`}
                              style={{
                                backgroundColor: seatColor(cell),
                                opacity: dimmed ? 0.38 : 1,
                                boxShadow: isWinner
                                  ? "0 0 0 2px var(--paper)"
                                  : "inset 0 0 0 1px rgba(8,13,24,0.35)",
                              }}
                            />
                            {idx === lastMove && !isWinner ? (
                              <span
                                aria-hidden
                                className="absolute left-1/2 top-1/2 block size-[20%] -translate-x-1/2 -translate-y-1/2 rounded-full"
                                style={{
                                  backgroundColor: "var(--ink-sunken)",
                                  opacity: dimmed ? 0.3 : 0.55,
                                }}
                              />
                            ) : null}
                          </span>
                        ) : null}
                      </span>
                    );
                  })}
                </button>
              );
            })}
          </div>

          {/* Column labels, aligned to the grid above. */}
          <div className="mt-1.5 grid grid-cols-7 gap-1 sm:gap-1.5" aria-hidden>
            {COLS.map((c) => (
              <span
                key={c}
                className="tabular block text-center text-[0.625rem] leading-none transition-colors"
                style={{
                  color: canPlay && hoverCol === c ? myColor : "var(--line-bright)",
                }}
              >
                {c + 1}
              </span>
            ))}
          </div>
        </div>
      </Panel>

      <div className="mt-2 flex items-baseline justify-between gap-3">
        <Eyebrow>
          Move <span className="tabular">{moveCount}</span>
        </Eyebrow>
        <Eyebrow>
          {result.over
            ? "Board closed"
            : canPlay
              ? "Pick a column"
              : "Opponent to drop"}
        </Eyebrow>
      </div>

      {error ? (
        <div className="mt-1.5">
          <StatusLine tone="error">{error}</StatusLine>
        </div>
      ) : null}
    </div>
  );
}
