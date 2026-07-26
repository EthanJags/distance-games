"use client";

import type { ReactNode } from "react";
import type { PlayerMeta, Seat } from "@/games/types";
import { seatColor } from "@/games/types";

/**
 * Shared primitives for the "Longwave" system. Game boards should build from
 * these so twelve games still read as one product.
 */

export function Panel({
  children,
  className = "",
  inset = false,
}: {
  children: ReactNode;
  className?: string;
  inset?: boolean;
}) {
  return (
    <div
      className={`rounded-[var(--radius)] border border-[var(--line)] ${
        inset ? "bg-[var(--ink-sunken)]" : "bg-[var(--ink-raised)]"
      } ${className}`}
    >
      {children}
    </div>
  );
}

export function Eyebrow({ children, className = "" }: { children: ReactNode; className?: string }) {
  return <div className={`eyebrow ${className}`}>{children}</div>;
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
  const base =
    "inline-flex items-center justify-center gap-2 rounded-[var(--radius)] px-4 py-2 text-sm font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-40";

  const styles =
    variant === "ghost"
      ? "border border-[var(--line)] text-[var(--paper)] hover:border-[var(--line-bright)] hover:bg-[var(--ink-raised)]"
      : variant === "seat"
        ? "border text-[var(--ink)] font-semibold"
        : "bg-[var(--paper)] text-[var(--ink)] hover:bg-white";

  const seatStyle =
    variant === "seat" && seat !== undefined
      ? { backgroundColor: seatColor(seat), borderColor: seatColor(seat) }
      : undefined;

  return (
    <button
      type={type}
      onClick={onClick}
      disabled={disabled}
      title={title}
      style={seatStyle}
      className={`${base} ${styles} ${className}`}
    >
      {children}
    </button>
  );
}

/** A player's identity chip. Colour is derived from seat, never from anything else. */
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
      className="flex min-w-0 items-center gap-2.5 rounded-[var(--radius)] border px-3 py-2 transition-colors"
      style={{
        borderColor: active ? color : "var(--line)",
        backgroundColor: active ? (seat === 0 ? "var(--p0-soft)" : "var(--p1-soft)") : "transparent",
      }}
    >
      <span
        aria-hidden
        className="size-2.5 shrink-0 rounded-full"
        style={{
          backgroundColor: connected ? color : "transparent",
          border: `1.5px solid ${color}`,
          opacity: connected ? 1 : 0.45,
        }}
      />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm leading-tight">
          {player ? player.name : <span className="text-[var(--haze)] italic">Open seat</span>}
          {isYou && player ? <span className="text-[var(--haze)]"> (you)</span> : null}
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
 * The wire: a hairline between two stations. Live and pulsing when both players
 * are connected, dim and dashed when someone drops. This is the presence
 * indicator, not decoration.
 */
export function Wire({ live }: { live: boolean }) {
  return (
    <div className="flex shrink-0 items-center px-1" aria-hidden>
      <svg width="44" height="10" viewBox="0 0 44 10" className={live ? "wire-live" : ""}>
        <line
          x1="0"
          y1="5"
          x2="44"
          y2="5"
          stroke={live ? "var(--p1)" : "var(--line-bright)"}
          strokeWidth="1"
          strokeDasharray={live ? undefined : "3 3"}
        />
      </svg>
    </div>
  );
}

/** Status line above the board. `tone` tints it when it's your move. */
export function StatusLine({
  children,
  tone = "idle",
}: {
  children: ReactNode;
  tone?: "idle" | "active" | "error" | "good";
}) {
  const color =
    tone === "error"
      ? "var(--bad)"
      : tone === "good"
        ? "var(--good)"
        : tone === "active"
          ? "var(--paper)"
          : "var(--haze)";
  return (
    <p className="text-center text-sm" style={{ color }} role="status" aria-live="polite">
      {children}
    </p>
  );
}
