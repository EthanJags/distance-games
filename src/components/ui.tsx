"use client";

import type { CSSProperties, ReactNode } from "react";
import type { PlayerMeta, Seat } from "@/games/types";
import { seatColor, seatColorSoft } from "@/games/types";

/**
 * Shared primitives for the "Werkbund" system. Game boards should build from
 * these so twelve games still read as one product.
 */

export function Panel({
  children,
  className = "",
  inset = false,
  style,
}: {
  children: ReactNode;
  className?: string;
  inset?: boolean;
  style?: CSSProperties;
}) {
  return (
    <div className={`${inset ? "frame-sunken" : "frame"} ${className}`} style={style}>
      {children}
    </div>
  );
}

export function Eyebrow({ children, className = "" }: { children: ReactNode; className?: string }) {
  return <div className={`eyebrow ${className}`}>{children}</div>;
}

/**
 * A section header: a big constructivist numeral, a rule, and a label. The
 * numbering is the navigation on a page with no chrome.
 */
export function SectionRule({ n, children }: { n: string; children: ReactNode }) {
  return (
    <div className="flex items-center gap-3 border-b-2 border-[var(--ink)] pb-2">
      <span className="tabular text-sm leading-none text-[var(--ink)]">{n}</span>
      <span className="h-2 w-2 shrink-0 bg-[var(--accent)]" aria-hidden />
      <Eyebrow className="flex-1 text-[var(--ink)]">{children}</Eyebrow>
    </div>
  );
}

/**
 * The seat mark. Both seats are circles; colour alone carries the seat.
 */
export function SeatMark({
  seat,
  size = 10,
  hollow = false,
}: {
  seat: Seat;
  size?: number;
  hollow?: boolean;
}) {
  const color = seatColor(seat);
  return (
    <span
      aria-hidden
      className="block shrink-0"
      style={{
        width: size,
        height: size,
        borderRadius: "50%",
        backgroundColor: hollow ? "transparent" : color,
        boxShadow: `inset 0 0 0 ${hollow ? 2 : 1}px ${hollow ? color : "var(--ink)"}`,
      }}
    />
  );
}

/**
 * The button's styling, exported so an anchor can wear it and be pixel-identical
 * to a real button. Hero CTAs are links to sections, not actions, and should
 * stay links — but they must not look like second-class ones.
 */
export function buttonClass(variant: "primary" | "ghost" | "seat" = "primary") {
  const base =
    "press inline-flex items-center justify-center gap-2 border-2 border-[var(--ink)] px-4 py-2 text-sm font-semibold uppercase tracking-[0.12em] " +
    "disabled:cursor-not-allowed disabled:border-[var(--faint)] disabled:bg-transparent disabled:text-[var(--muted)] disabled:shadow-none";

  const styles =
    variant === "ghost"
      ? "bg-transparent text-[var(--ink)] hover:bg-[var(--accent)]"
      : variant === "seat"
        ? "block-shadow-sm text-white"
        : "block-shadow-sm bg-[var(--ink)] text-[var(--paper)] hover:bg-[var(--p1)]";

  return `${base} ${styles}`;
}

type ButtonProps = {
  children: ReactNode;
  onClick?: () => void;
  disabled?: boolean;
  variant?: "primary" | "ghost" | "seat";
  seat?: Seat;
  type?: "button" | "submit";
  className?: string;
  title?: string;
};

export function Button({
  children,
  onClick,
  disabled,
  variant = "primary",
  seat,
  type = "button",
  className = "",
  title,
}: ButtonProps) {
  const seatStyle =
    variant === "seat" && seat !== undefined ? { backgroundColor: seatColor(seat) } : undefined;

  return (
    <button
      type={type}
      onClick={onClick}
      disabled={disabled}
      title={title}
      style={seatStyle}
      className={`${buttonClass(variant)} ${className}`}
    >
      {children}
    </button>
  );
}

/** A player's identity chip. Colour and shape are derived from seat, never from anything else. */
export function PlayerChip({
  player,
  seat,
  connected,
  isYou,
  active,
  score,
}: {
  player: PlayerMeta | null;
  seat: Seat;
  connected: boolean;
  isYou: boolean;
  active?: boolean;
  score?: number;
}) {
  const color = seatColor(seat);
  return (
    <div
      className="flex min-w-0 items-center gap-2.5 border-2 px-3 py-2 transition-colors"
      style={{
        borderColor: "var(--ink)",
        backgroundColor: active ? seatColorSoft(seat) : "var(--card)",
      }}
    >
      <SeatMark seat={seat} size={12} hollow={!connected} />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-medium leading-tight">
          {player ? player.name : <span className="text-[var(--muted)]">Open seat</span>}
          {isYou && player ? <span className="font-normal text-[var(--muted)]"> (you)</span> : null}
        </span>
        <span className="eyebrow block leading-tight" style={{ fontSize: "0.625rem" }}>
          {player ? (connected ? "connected" : "reconnecting…") : "waiting"}
        </span>
      </span>
      {score !== undefined ? (
        <span className="tabular text-lg leading-none" style={{ color }}>
          {score}
        </span>
      ) : null}
    </div>
  );
}

/**
 * The connector: a black rule between two stations with a yellow block running
 * it. The block travels while both players are connected and stops dead when
 * someone drops. This is the presence indicator, not decoration.
 */
export function Wire({ live }: { live: boolean }) {
  return (
    <div className="flex shrink-0 items-center px-1.5" aria-hidden>
      <span className="relative block h-3 w-11">
        <span className="absolute left-0 top-1/2 h-0.5 w-full -translate-y-1/2 bg-[var(--ink)]" />
        <span
          className={`absolute top-1/2 block size-2.5 ${live ? "traverse bg-[var(--accent)]" : ""}`}
          style={
            live
              ? undefined
              : {
                  left: "50%",
                  transform: "translate(-50%, -50%)",
                  backgroundColor: "var(--paper)",
                  boxShadow: "inset 0 0 0 2px var(--ink)",
                }
          }
        />
      </span>
    </div>
  );
}

/**
 * Status line above the board. Tone is carried by the block it sits in, not by
 * coloured text: yellow means attend to this, red means something went wrong.
 */
export function StatusLine({
  children,
  tone = "idle",
}: {
  children: ReactNode;
  tone?: "idle" | "active" | "error" | "good";
}) {
  const styles =
    tone === "error"
      ? "bg-[var(--p0)] text-white"
      : tone === "good"
        ? "bg-[var(--accent)] text-[var(--ink)]"
        : tone === "active"
          ? "bg-[var(--ink)] text-[var(--paper)]"
          : "text-[var(--muted)]";

  return (
    <p className="text-center" role="status" aria-live="polite">
      <span
        className={`inline-block px-3 py-1 text-sm font-medium tracking-[0.02em] ${styles}`}
      >
        {children}
      </span>
    </p>
  );
}
