"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Eyebrow, Panel, SeatMark, StatusLine } from "@/components/ui";
import type { BoardProps, Seat } from "@/games/types";
import { seatColor } from "@/games/types";
import { SQUARE_NAMES } from "./core";
import { legalMovesFor, type ChessState, type PromotionPiece } from "./engine";

/**
 * Chess, drawn in a system with no black and no white pieces.
 *
 * Seat 0 is red and seat 1 is blue here as in every other game, so the sides
 * cannot be told apart by the usual means. What carries White and Black instead
 * is the *weight* of the piece: White's are hollow — a paper body with a keyline
 * in the seat's colour — and Black's are solid, filled with the seat's colour
 * and detailed in ink. Two channels, colour and fill, and either one alone is
 * enough to read the board.
 *
 * Yellow stays what it is everywhere else: the affordance. The selected square,
 * the legal-move dots and the last move are yellow and nothing else is. Check is
 * marked in ink, because black is structure and damage.
 */

/**
 * The outline and solid glyph sets are the same drawing twice over, so stacking
 * one on the other gives a filled body with its own contour on top.
 */
const OUTLINE: Record<string, string> = { k: "♔", q: "♕", r: "♖", b: "♗", n: "♘", p: "♙" };
const SOLID: Record<string, string> = { k: "♚", q: "♛", r: "♜", b: "♝", n: "♞", p: "♟" };
const NAMES: Record<string, string> = {
  k: "king",
  q: "queen",
  r: "rook",
  b: "bishop",
  n: "knight",
  p: "pawn",
};

/** Symbol faces first: the body fonts have no chess glyphs and would fall back badly. */
const GLYPH_FONT =
  '"Apple Symbols", "Segoe UI Symbol", "Noto Sans Symbols 2", "DejaVu Sans", serif';

/** Roughly 78% of a square at every width the board is used at. */
const GLYPH_SIZE = "clamp(1.35rem, 8.1vw, 3rem)";

const PROMOTION_ORDER: PromotionPiece[] = ["q", "r", "b", "n"];

const START_COUNTS: Record<string, number> = { p: 8, n: 2, b: 2, r: 2, q: 1 };
const PIECE_VALUE: Record<string, number> = { p: 1, n: 3, b: 3, r: 5, q: 9 };

function Glyph({ piece, seat, size }: { piece: string; seat: Seat; size?: string }) {
  const type = piece.toLowerCase();
  const isWhitePiece = piece === piece.toUpperCase();
  const color = seatColor(seat);
  return (
    <span
      aria-hidden
      className="pointer-events-none grid place-items-center leading-none"
      style={{ fontFamily: GLYPH_FONT, fontSize: size ?? GLYPH_SIZE }}
    >
      <span
        className="col-start-1 row-start-1"
        style={{ color: isWhitePiece ? "var(--card)" : color }}
      >
        {SOLID[type]}
      </span>
      <span
        className="col-start-1 row-start-1"
        style={{ color: isWhitePiece ? color : "var(--ink)" }}
      >
        {OUTLINE[type]}
      </span>
    </span>
  );
}

/**
 * One end of the board: whose side it is, and what they have lost.
 *
 * The pieces are drawn in that side's own colour, so the strip needs no key —
 * and naming the side here is what makes "red is White this game" legible at a
 * glance, which matters in a palette where the pieces are not black and white.
 */
function Losses({ board, white, seat }: { board: string; white: boolean; seat: Seat }) {
  const lost: string[] = [];
  let points = 0;
  for (const type of ["q", "r", "b", "n", "p"]) {
    const letter = white ? type.toUpperCase() : type;
    let present = 0;
    for (const ch of board) if (ch === letter) present++;
    // A promotion can leave more queens on the board than the game started
    // with, so this floors at zero rather than counting backwards.
    const missing = Math.max(0, START_COUNTS[type] - present);
    for (let i = 0; i < missing; i++) lost.push(letter);
    points += missing * PIECE_VALUE[type];
  }

  return (
    <div className="flex min-h-[1.5rem] items-center gap-1.5">
      <SeatMark seat={seat} size={9} />
      <Eyebrow>{white ? "white" : "black"}</Eyebrow>
      <span className="flex flex-wrap items-center">
        {lost.map((piece, i) => (
          <Glyph key={i} piece={piece} seat={seat} size="0.95rem" />
        ))}
      </span>
      {points > 0 ? (
        <span className="tabular text-[0.625rem] leading-none text-[var(--muted)]">−{points}</span>
      ) : null}
    </div>
  );
}

export default function ChessBoard({
  view,
  seat,
  isMyTurn,
  result,
  sendMove,
  error,
}: BoardProps<ChessState>) {
  const { board, whiteSeat, side, lastMove, checkSquare, san, status } = view;
  /*
    Both of these are tagged with the ply they were made at, and read back only
    while that ply is still current. A move landing — the opponent's, or your
    own coming back from the server — therefore drops a stale selection without
    an effect having to notice and clear it.
  */
  const [selection, setSelection] = useState<{ ply: number; square: number } | null>(null);
  const [promotion, setPromotion] = useState<{ ply: number; from: number; to: number } | null>(
    null
  );
  /** Null means "follow the seat"; set once the player asks for a fixed view. */
  const [flipOverride, setFlipOverride] = useState<boolean | null>(null);

  /*
    The seat this browser sits in, fixed at the first render.

    Online it never changes and this is simply `seat`. Hot-seat is why it is a
    ref: there `seat` is whoever is to move, so orienting the board by it would
    spin the board on every move — and in one-player mode it would spin twice
    inside the bot's think time. So the board holds still and offers a Flip.
    Which end is White still tracks `whiteSeat`, so a rematch that swaps the
    colours turns the board around by itself.
  */
  const [viewerSeat] = useState(seat);
  const mySide = seat === whiteSeat ? "w" : "b";
  const blackSeat: Seat = whiteSeat === 0 ? 1 : 0;
  const sideToMoveSeat: Seat = side === "w" ? whiteSeat : blackSeat;
  const canPlay = isMyTurn && !result.over && side === mySide;

  // Whichever side the viewer has plays up the screen, which is the only
  // orientation that makes "forward" mean the same thing to both players.
  const flipped = flipOverride ?? viewerSeat !== whiteSeat;
  // The captured-piece strips belong to the ends of the board they sit at, so
  // they follow the orientation rather than the seat.
  const bottomSeat: Seat = flipped ? blackSeat : whiteSeat;
  const topSeat: Seat = flipped ? whiteSeat : blackSeat;

  const legal = useMemo(() => (canPlay ? legalMovesFor(view) : []), [canPlay, view]);

  /** from → to → whether that move needs a promotion piece. */
  const movesFrom = useMemo(() => {
    const map = new Map<number, Map<number, boolean>>();
    for (const move of legal) {
      let targets = map.get(move.from);
      if (!targets) {
        targets = new Map();
        map.set(move.from, targets);
      }
      targets.set(move.to, move.promotion);
    }
    return map;
  }, [legal]);

  const selected = selection !== null && selection.ply === view.ply ? selection.square : null;
  const promoting = promotion !== null && promotion.ply === view.ply ? promotion : null;
  const targets = selected === null ? undefined : movesFrom.get(selected);

  const history = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = history.current;
    if (el) el.scrollLeft = el.scrollWidth;
  }, [san.length]);

  function mine(square: number): boolean {
    const piece = board[square];
    if (piece === ".") return false;
    return (piece === piece.toUpperCase()) === (mySide === "w");
  }

  function onSquare(square: number): void {
    if (!canPlay || promoting) return;
    if (selected !== null) {
      const needsPromotion = movesFrom.get(selected)?.get(square);
      if (needsPromotion !== undefined) {
        if (needsPromotion) setPromotion({ ply: view.ply, from: selected, to: square });
        else {
          sendMove({ from: selected, to: square });
          setSelection(null);
        }
        return;
      }
      if (square === selected) {
        setSelection(null);
        return;
      }
    }
    setSelection(
      mine(square) && movesFrom.has(square) ? { ply: view.ply, square } : null
    );
  }

  const squares = Array.from({ length: 64 }, (_, i) => (flipped ? 63 - i : i));

  return (
    <div className="mx-auto w-full max-w-[34rem]">
      <div className="mb-2 flex items-end justify-between gap-3">
        <Eyebrow>
          You play {mySide === "w" ? "white" : "black"}
        </Eyebrow>
        <button
          type="button"
          onClick={() => setFlipOverride(!flipped)}
          className="eyebrow press border-2 border-[var(--ink)] px-2 py-1 text-[var(--ink)] hover:bg-[var(--accent)]"
        >
          Flip
        </button>
      </div>

      <Panel className="block-shadow relative p-2 sm:p-3">
        <Losses board={board} white={topSeat === whiteSeat} seat={topSeat} />

        <div className="frame-sunken mt-1.5 grid grid-cols-8 overflow-hidden">
          {squares.map((square) => {
            const piece = board[square];
            const dark = (((square >> 3) + (square & 7)) & 1) === 1;
            const isSelected = square === selected;
            const isTarget = targets?.has(square) ?? false;
            const isCapture = isTarget && piece !== ".";
            const isLast = lastMove !== null && (square === lastMove.from || square === lastMove.to);
            const inCheck = square === checkSquare;
            const owner: Seat = piece === "." ? 0 : piece === piece.toUpperCase() ? whiteSeat : blackSeat;
            const name = SQUARE_NAMES[square];

            const background = isSelected
              ? "var(--accent)"
              : isLast
                ? "var(--accent-soft)"
                : dark
                  ? "var(--faint)"
                  : "var(--paper)";

            // One ring per square, so these are deliberately ordered: check is
            // the thing you must not miss, then the capture you can make.
            const ring = inCheck
              ? "inset 0 0 0 3px var(--ink)"
              : isCapture
                ? "inset 0 0 0 3px var(--accent)"
                : undefined;

            return (
              <button
                key={square}
                type="button"
                disabled={!canPlay || (!isTarget && !mine(square))}
                onClick={() => onSquare(square)}
                aria-label={
                  `${name}${piece === "." ? ", empty" : `, ${NAMES[piece.toLowerCase()]}`}` +
                  `${isTarget ? " — legal move" : ""}${inCheck ? " — in check" : ""}`
                }
                className={`relative block aspect-square w-full transition-colors focus-visible:[outline-offset:-4px] ${
                  canPlay && (isTarget || mine(square)) ? "cursor-pointer" : "cursor-default"
                } ${lastMove !== null && square === lastMove.to ? "animate-mark" : ""}`}
                style={{ backgroundColor: background, boxShadow: ring }}
              >
                {/* Coordinates ride the edge squares rather than taking a gutter. */}
                {(flipped ? (square & 7) === 7 : (square & 7) === 0) ? (
                  <span
                    aria-hidden
                    className="tabular absolute left-[3px] top-[2px] text-[0.5rem] leading-none opacity-60"
                  >
                    {8 - (square >> 3)}
                  </span>
                ) : null}
                {(flipped ? square >> 3 === 0 : square >> 3 === 7) ? (
                  <span
                    aria-hidden
                    className="tabular absolute bottom-[2px] right-[3px] text-[0.5rem] leading-none opacity-60"
                  >
                    {"abcdefgh"[square & 7]}
                  </span>
                ) : null}

                {piece !== "." ? (
                  <span
                    key={`${piece}-${square}`}
                    className={`absolute inset-0 grid place-items-center ${
                      lastMove !== null && square === lastMove.to ? "animate-pop" : ""
                    }`}
                  >
                    <Glyph piece={piece} seat={owner} />
                  </span>
                ) : null}

                {/* The legal-move dot: an affordance, so yellow, and never a piece. */}
                {isTarget && !isCapture ? (
                  <span
                    aria-hidden
                    className="absolute left-1/2 top-1/2 block size-[26%] -translate-x-1/2 -translate-y-1/2 rounded-full"
                    style={{
                      backgroundColor: "var(--accent)",
                      boxShadow: "inset 0 0 0 2px var(--ink)",
                    }}
                  />
                ) : null}
              </button>
            );
          })}
        </div>

        <div className="mt-1.5">
          <Losses board={board} white={bottomSeat === whiteSeat} seat={bottomSeat} />
        </div>

        {promoting ? (
          <div
            className="absolute inset-0 grid place-items-center p-4"
            style={{ backgroundColor: "color-mix(in srgb, var(--paper) 88%, transparent)" }}
          >
            <Panel className="block-shadow p-3">
              <Eyebrow className="text-center text-[var(--ink)]">Promote to</Eyebrow>
              <div className="mt-2 flex gap-1.5">
                {PROMOTION_ORDER.map((choice) => (
                  <button
                    key={choice}
                    type="button"
                    aria-label={NAMES[choice]}
                    onClick={() => {
                      sendMove({ from: promoting.from, to: promoting.to, promotion: choice });
                      setPromotion(null);
                      setSelection(null);
                    }}
                    className="press grid size-12 place-items-center border-2 border-[var(--ink)] bg-[var(--card)] hover:bg-[var(--accent)]"
                  >
                    <Glyph
                      piece={mySide === "w" ? choice.toUpperCase() : choice}
                      seat={seat}
                      size="1.9rem"
                    />
                  </button>
                ))}
              </div>
            </Panel>
          </div>
        ) : null}
      </Panel>

      <div className="mt-3 flex items-center justify-between gap-3">
        <Eyebrow>
          Move <span className="tabular">{view.fullmove}</span>
        </Eyebrow>
        <div className="flex items-center gap-2">
          <SeatMark seat={sideToMoveSeat} size={9} />
          <Eyebrow>
            {status !== "playing"
              ? "Board closed"
              : canPlay
                ? "Your move"
                : `${side === "w" ? "White" : "Black"} to move`}
          </Eyebrow>
        </div>
      </div>

      {san.length > 0 ? (
        <div
          ref={history}
          className="tabular mt-2 flex gap-3 overflow-x-auto border-t-2 border-[var(--ink)] pt-2 text-xs text-[var(--muted)]"
        >
          {san.map((move, i) =>
            i % 2 === 0 ? (
              <span key={i} className="whitespace-nowrap">
                <span className="opacity-50">{i / 2 + 1}.</span> {move}
                {san[i + 1] ? ` ${san[i + 1]}` : ""}
              </span>
            ) : null
          )}
        </div>
      ) : null}

      {error ? (
        <div className="mt-2">
          <StatusLine tone="error">{error}</StatusLine>
        </div>
      ) : null}
    </div>
  );
}
