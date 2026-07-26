"use client";

import { useCallback, useEffect, useRef } from "react";
import { Eyebrow, Panel, StatusLine } from "@/components/ui";
import type { Seat, StageProps } from "@/games/types";
import {
  BALL_R,
  FIELD_H,
  FIELD_W,
  PADDLE_H,
  PADDLE_INSET,
  PADDLE_W,
  SERVE_TICKS,
  WIN_SCORE,
  type PongInput,
  type PongWorld,
} from "./engine";

/**
 * The table. Everything inside the frame is drawn by hand at 60fps from
 * `worldRef.current` — React never sees the world, it only owns the chrome
 * around the canvas, which changes a handful of times per match.
 *
 * Canvas can't read CSS variables, so the palette is repeated literally here.
 */
const PAPER = "#f0ebdf";
const CARD = "#ffffff";
const INK = "#141310";
const MUTED = "#6d6759";
const FAINT = "#d5cebc";
const P0 = "#d5311f";
const P1 = "#1b4a9c";
const ACCENT = "#f0b510";

const MONO = "ui-monospace, SFMono-Regular, Menlo, monospace";
const SANS = 'system-ui, -apple-system, "Segoe UI", sans-serif';

const PADDLE_HALF = PADDLE_H / 2;
/** Keyboard fallback: fractions of the table per second. */
const KEY_SPEED = 1.5;
/** Retina is worth paying for; a 3x phone buffer is not. */
const MAX_DPR = 2;

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function seatColor(seat: Seat): string {
  return seat === 0 ? P0 : P1;
}

/** A centred block of text on a card, square-cornered and ruled. Used for both overlays. */
function plaque(ctx: CanvasRenderingContext2D, title: string, sub: string | null) {
  const w = 560;
  const h = sub === null ? 108 : 152;
  const x = (FIELD_W - w) / 2;
  const y = (FIELD_H - h) / 2;

  ctx.fillStyle = "rgba(20, 19, 16, 0.55)";
  ctx.fillRect(0, 0, FIELD_W, FIELD_H);

  ctx.fillStyle = CARD;
  ctx.fillRect(x, y, w, h);
  ctx.lineWidth = 4;
  ctx.strokeStyle = INK;
  ctx.strokeRect(x + 2, y + 2, w - 4, h - 4);
  // The yellow bar is the system's "look here" mark, never a player's colour.
  ctx.fillStyle = ACCENT;
  ctx.fillRect(x, y, w, 10);

  ctx.textAlign = "center";
  ctx.textBaseline = "alphabetic";
  ctx.fillStyle = INK;
  ctx.font = `700 40px ${SANS}`;
  ctx.fillText(title, FIELD_W / 2, y + (sub === null ? 74 : 82));

  if (sub !== null) {
    ctx.fillStyle = MUTED;
    ctx.font = `500 20px ${SANS}`;
    ctx.fillText(sub, FIELD_W / 2, y + 118);
  }
}

export default function PongStage({
  worldRef,
  seat,
  setInput,
  net,
  presence,
  result,
}: StageProps<PongWorld, PongInput>) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  /** This browser's desired paddle position, 0..1. Mouse and keyboard both write it. */
  const targetRef = useRef(0.5);
  const sentRef = useRef(-1);
  const keysRef = useRef({ up: false, down: false });

  /** Props the draw loop needs, mirrored so the loop never has to restart. */
  const viewRef = useRef({ seat, net, presence, result });
  useEffect(() => {
    viewRef.current = { seat, net, presence, result };
  }, [seat, net, presence, result]);

  const opponentPresent = presence[0] && presence[1];
  const playing = opponentPresent && !result.over;

  /** Pointer client Y → normalised field position, undoing the letterbox. */
  const trackPointer = useCallback((clientY: number) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    if (rect.height === 0) return;
    const scale = Math.min(rect.width / FIELD_W, rect.height / FIELD_H);
    const top = rect.top + (rect.height - FIELD_H * scale) / 2;
    targetRef.current = clamp01((clientY - top) / (FIELD_H * scale));
  }, []);

  // --- keyboard fallback ---------------------------------------------------
  useEffect(() => {
    const isTyping = (target: EventTarget | null) =>
      target instanceof HTMLElement &&
      (target.isContentEditable ||
        target.tagName === "INPUT" ||
        target.tagName === "TEXTAREA" ||
        target.tagName === "SELECT");

    const set = (event: KeyboardEvent, down: boolean) => {
      if (isTyping(event.target)) return;
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (event.key === "ArrowUp" || event.key === "w") {
        keysRef.current.up = down;
      } else if (event.key === "ArrowDown" || event.key === "s") {
        keysRef.current.down = down;
      } else {
        return;
      }
      // Only once we know it's a paddle key, so the page still scrolls otherwise.
      event.preventDefault();
    };

    const onDown = (event: KeyboardEvent) => set(event, true);
    const onUp = (event: KeyboardEvent) => set(event, false);

    window.addEventListener("keydown", onDown, { passive: false });
    window.addEventListener("keyup", onUp);
    return () => {
      window.removeEventListener("keydown", onDown);
      window.removeEventListener("keyup", onUp);
    };
  }, []);

  // --- the draw loop -------------------------------------------------------
  useEffect(() => {
    const canvas = canvasRef.current;
    const host = hostRef.current;
    if (!canvas || !host) return;

    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    let cssW = host.clientWidth;
    let cssH = host.clientHeight;
    let dpr = 0;
    let dirty = true;

    const observer = new ResizeObserver((entries) => {
      const box = entries[0]?.contentRect;
      if (!box) return;
      cssW = box.width;
      cssH = box.height;
      dirty = true;
    });
    observer.observe(host);

    let frame = 0;
    let last = 0;

    const render = (now: number) => {
      frame = requestAnimationFrame(render);

      const elapsed = last === 0 ? 0 : Math.min((now - last) / 1000, 0.1);
      last = now;

      // --- input: keyboard nudges the same target the pointer writes --------
      const keys = keysRef.current;
      if (keys.up !== keys.down) {
        targetRef.current = clamp01(
          targetRef.current + (keys.down ? 1 : -1) * KEY_SPEED * elapsed
        );
      }
      if (targetRef.current !== sentRef.current) {
        sentRef.current = targetRef.current;
        setInput({ paddle: targetRef.current });
      }

      // --- backing store ----------------------------------------------------
      const nextDpr = Math.min(window.devicePixelRatio || 1, MAX_DPR);
      if (dirty || nextDpr !== dpr) {
        dpr = nextDpr;
        dirty = false;
        canvas.width = Math.max(1, Math.round(cssW * dpr));
        canvas.height = Math.max(1, Math.round(cssH * dpr));
      }
      if (cssW < 1 || cssH < 1) return;

      const world = worldRef.current;
      const view = viewRef.current;
      const me = view.seat;
      const them: Seat = me === 0 ? 1 : 0;

      const scale = Math.min(cssW / FIELD_W, cssH / FIELD_H);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.fillStyle = CARD;
      ctx.fillRect(0, 0, cssW, cssH);
      ctx.translate((cssW - FIELD_W * scale) / 2, (cssH - FIELD_H * scale) / 2);
      ctx.scale(scale, scale);

      // --- table ------------------------------------------------------------
      ctx.fillStyle = PAPER;
      ctx.fillRect(0, 0, FIELD_W, FIELD_H);

      ctx.strokeStyle = INK;
      ctx.lineWidth = 4;
      ctx.setLineDash([18, 18]);
      ctx.beginPath();
      ctx.moveTo(FIELD_W / 2, 0);
      ctx.lineTo(FIELD_W / 2, FIELD_H);
      ctx.stroke();
      ctx.setLineDash([]);

      // --- score ------------------------------------------------------------
      ctx.textBaseline = "alphabetic";
      ctx.font = `700 92px ${MONO}`;
      ctx.textAlign = "right";
      ctx.fillStyle = P0;
      ctx.fillText(String(world.scores[0]), FIELD_W / 2 - 34, 104);
      ctx.textAlign = "left";
      ctx.fillStyle = P1;
      ctx.fillText(String(world.scores[1]), FIELD_W / 2 + 34, 104);

      ctx.font = `600 13px ${SANS}`;
      ctx.textAlign = "center";
      ctx.fillStyle = MUTED;
      ctx.fillText(`FIRST TO ${WIN_SCORE}`, FIELD_W / 2, 132);

      if (world.rally > 0) {
        ctx.fillStyle = MUTED;
        ctx.font = `500 14px ${MONO}`;
        ctx.fillText(`rally ${world.rally}`, FIELD_W / 2, FIELD_H - 20);
      }

      // --- net status, small and out of the way -----------------------------
      ctx.textAlign = "left";
      ctx.fillStyle = MUTED;
      ctx.font = `500 14px ${MONO}`;
      const rtt = view.net.rttMs !== null ? `  ${Math.round(view.net.rttMs)}ms` : "";
      ctx.fillText(`${view.net.mode}${rtt}`, 18, FIELD_H - 20);

      // --- paddles ----------------------------------------------------------
      for (const s of [0, 1] as const) {
        const x = s === 0 ? PADDLE_INSET : FIELD_W - PADDLE_INSET - PADDLE_W;
        const y = world.paddles[s] - PADDLE_HALF;

        ctx.fillStyle = seatColor(s);
        ctx.fillRect(x, y, PADDLE_W, PADDLE_H);
        ctx.strokeStyle = INK;
        ctx.lineWidth = 3;
        ctx.strokeRect(x + 1.5, y + 1.5, PADDLE_W - 3, PADDLE_H - 3);

        if (s === me) {
          // Your paddle wears the affordance colour so you never hunt for it.
          ctx.strokeStyle = ACCENT;
          ctx.lineWidth = 3;
          ctx.strokeRect(x - 6, y - 6, PADDLE_W + 12, PADDLE_H + 12);
          ctx.fillStyle = ACCENT;
          ctx.font = `700 15px ${SANS}`;
          ctx.textAlign = "center";
          const labelY = Math.min(Math.max(y - 18, 28), FIELD_H - 14);
          ctx.fillText("YOU", x + PADDLE_W / 2, labelY);
        }
      }

      // --- ball. Square, like the original. Its outline says who touched it last.
      ctx.fillStyle = INK;
      ctx.fillRect(world.ball.x - BALL_R, world.ball.y - BALL_R, BALL_R * 2, BALL_R * 2);
      if (world.lastHit !== null) {
        ctx.strokeStyle = seatColor(world.lastHit);
        ctx.lineWidth = 3;
        ctx.strokeRect(
          world.ball.x - BALL_R - 1.5,
          world.ball.y - BALL_R - 1.5,
          BALL_R * 2 + 3,
          BALL_R * 2 + 3
        );
      }

      // --- serve countdown --------------------------------------------------
      if (world.serveIn > 0) {
        const dir = world.serveTo === 1 ? 1 : -1;
        const tip = FIELD_W / 2 + dir * 118;
        const base = FIELD_W / 2 + dir * 74;

        ctx.fillStyle = ACCENT;
        ctx.beginPath();
        ctx.moveTo(tip, FIELD_H / 2);
        ctx.lineTo(base, FIELD_H / 2 - 26);
        ctx.lineTo(base, FIELD_H / 2 + 26);
        ctx.closePath();
        ctx.fill();

        const count = Math.ceil(world.serveIn / (SERVE_TICKS / 3));
        ctx.fillStyle = ACCENT;
        ctx.fillRect(FIELD_W / 2 - 27, FIELD_H / 2 + 76, 54, 54);
        ctx.fillStyle = INK;
        ctx.font = `700 34px ${MONO}`;
        ctx.textAlign = "center";
        ctx.fillText(String(count), FIELD_W / 2, FIELD_H / 2 + 116);

        ctx.fillStyle = MUTED;
        ctx.font = `600 13px ${SANS}`;
        ctx.fillText(
          world.serveTo === me ? "SERVING TO YOU" : "SERVING TO OPPONENT",
          FIELD_W / 2,
          FIELD_H / 2 + 156
        );
      }

      // --- overlays ---------------------------------------------------------
      if (!view.presence[0] || !view.presence[1]) {
        plaque(ctx, "waiting for opponent", "the table opens when both seats are filled");
      } else {
        // The world knows first; the server's result is the backstop.
        const outcome = view.result;
        const winner: Seat | null =
          world.scores[0] >= WIN_SCORE
            ? 0
            : world.scores[1] >= WIN_SCORE
              ? 1
              : outcome.over
                ? outcome.winner
                : null;
        if (winner !== null) {
          plaque(
            ctx,
            winner === me ? "you win" : "you lose",
            `${world.scores[me]} – ${world.scores[them]}`
          );
        }
      }

      // --- frame, drawn last so nothing bleeds over the rule -----------------
      ctx.strokeStyle = INK;
      ctx.lineWidth = 4;
      ctx.strokeRect(2, 2, FIELD_W - 4, FIELD_H - 4);
    };

    frame = requestAnimationFrame(render);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
    };
  }, [setInput, worldRef]);

  const status = !opponentPresent
    ? "Waiting for the other seat"
    : result.over
      ? result.winner === seat
        ? "You took the table"
        : "Your opponent took the table"
      : "Move the mouse over the table to steer your paddle";

  return (
    <div className="mx-auto w-full max-w-[56rem]">
      <Panel className="block-shadow p-2 sm:p-3">
        <div
          ref={hostRef}
          className="frame-sunken relative w-full"
          style={{ aspectRatio: `${FIELD_W} / ${FIELD_H}`, backgroundColor: FAINT }}
        >
          <canvas
            ref={canvasRef}
            aria-label={`Ping pong table. You are seat ${seat + 1}, ${
              seat === 0 ? "red on the left" : "blue on the right"
            }. Steer with the mouse or the up and down arrow keys.`}
            role="img"
            className="block h-full w-full"
            style={{ touchAction: "none", cursor: playing ? "none" : "default" }}
            onPointerDown={(event) => trackPointer(event.clientY)}
            onPointerMove={(event) => trackPointer(event.clientY)}
          />
        </div>
      </Panel>

      <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
        <Eyebrow>Mouse, touch, or ↑ ↓ keys</Eyebrow>
        <Eyebrow>Hit off the paddle tip for a steeper return</Eyebrow>
      </div>

      <div className="mt-2">
        <StatusLine tone={result.over ? "good" : opponentPresent ? "idle" : "active"}>
          {status}
        </StatusLine>
      </div>
    </div>
  );
}
