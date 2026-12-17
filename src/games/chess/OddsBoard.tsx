"use client";

import { useState } from "react";
import { Button, Eyebrow, Panel, SeatMark } from "@/components/ui";
import type { BoardProps, Seat } from "@/games/types";
import ChessBoard from "./Board";
import type { ChessState } from "./engine";
import { ODDS_PIECES, type OddsPiece, type OddsState } from "./odds";

/** The same glyphs the chess board draws, hollow — a piece taken off. */
const GLYPH: Record<OddsPiece, string> = { p: "♙", n: "♘", r: "♖", q: "♕" };
const GLYPH_FONT =
  '"Apple Symbols", "Segoe UI Symbol", "Noto Sans Symbols 2", "DejaVu Sans", serif';

/**
 * Odds chess: a setup panel, then the plain chess board.
 *
 * The setup ignores `isMyTurn` on purpose. Nobody holds the turn while the
 * odds are open — either player may set them — exactly as Battleship's
 * placement phase works.
 */
export default function OddsChessBoard(props: BoardProps<OddsState>) {
  const { view, players, seat, result, sendMove } = props;
  const name = (s: Seat) => players[s]?.name ?? `Seat ${s + 1}`;

  // Default to the other player giving the odds: the person choosing is
  // usually the one asking for a handicap.
  const [giver, setGiver] = useState<Seat>(seat === 0 ? 1 : 0);
  const [piece, setPiece] = useState<OddsPiece>("n");

  if (view.phase === "play") {
    const given = ODDS_PIECES.find((p) => p.piece === view.odds.piece)!;
    return (
      <div>
        <p className="mx-auto mb-3 flex max-w-[34rem] items-center gap-2 text-sm">
          <SeatMark seat={view.odds.giver} size={9} />
          <span>
            <span className="font-medium">{name(view.odds.giver)}</span> plays without their{" "}
            {given.square}.
          </span>
        </p>
        <ChessBoard {...(props as unknown as BoardProps<ChessState>)} view={view.game} />
      </div>
    );
  }

  return (
    <Panel className="block-shadow mx-auto max-w-[34rem] p-5">
      <Eyebrow className="text-[var(--ink)]">Who plays short?</Eyebrow>
      <div className="mt-2 grid grid-cols-2 gap-2">
        {[0, 1].map((s) => (
          <button
            key={s}
            type="button"
            aria-pressed={giver === s}
            onClick={() => setGiver(s)}
            className={`press flex items-center gap-2 border-2 border-[var(--ink)] px-3 py-2.5 text-left text-sm font-medium ${
              giver === s ? "bg-[var(--accent)]" : "bg-[var(--card)] hover:bg-[var(--accent-soft)]"
            }`}
          >
            <SeatMark seat={s} size={10} />
            <span className="truncate">
              {name(s)}
              {s === seat ? <span className="font-normal text-[var(--muted)]"> (you)</span> : null}
            </span>
            <span className="ml-auto eyebrow">{view.whiteSeat === s ? "white" : "black"}</span>
          </button>
        ))}
      </div>

      <Eyebrow className="mt-5 block text-[var(--ink)]">What do they give up?</Eyebrow>
      <div className="mt-2 grid grid-cols-4 gap-2">
        {ODDS_PIECES.map((p) => (
          <button
            key={p.piece}
            type="button"
            aria-pressed={piece === p.piece}
            onClick={() => setPiece(p.piece)}
            className={`press flex flex-col items-center gap-1 border-2 border-[var(--ink)] px-2 py-2.5 ${
              piece === p.piece ? "bg-[var(--accent)]" : "bg-[var(--card)] hover:bg-[var(--accent-soft)]"
            }`}
          >
            <span aria-hidden className="text-3xl leading-none" style={{ fontFamily: GLYPH_FONT }}>
              {GLYPH[p.piece]}
            </span>
            <span className="eyebrow text-[var(--ink)]">{p.label}</span>
          </button>
        ))}
      </div>

      <p className="mt-4 text-sm text-[var(--muted)]">
        {name(giver)} starts without their {ODDS_PIECES.find((p) => p.piece === piece)!.square}
        {piece === "r" ? ", and can't castle queenside" : ""}. Either of you can set this.
      </p>

      <div className="mt-4">
        <Button
          className="w-full"
          disabled={result.over}
          onClick={() => sendMove({ type: "odds", giver, piece })}
        >
          Start the game
        </Button>
      </div>
    </Panel>
  );
}
