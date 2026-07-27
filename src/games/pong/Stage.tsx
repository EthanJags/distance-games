"use client";

import { useEffect, useRef } from "react";
import { Eyebrow, Panel, SeatMark, StatusLine } from "@/components/ui";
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

/**
 * One seat's half of the keyboard, marked with that seat's colour. Hot-seat
 * only: with two people at one desk the keys are useless unless you can tell
 * at a glance which set is yours.
 */
function ControlHint({ seat, keys }: { seat: Seat; keys: string }) {
  return (
    <div className="flex items-center gap-2">
      <SeatMark seat={seat} />
      <Eyebrow>{keys}</Eyebrow>
    </div>
  );
}

export default function PongStage({
  worldRef,
  seat,
  setInput,
  hotseat = false,
  net,
  presence,
  result,
}: StageProps<PongWorld, PongInput>) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  /**
   * Desired paddle positions, 0..1, indexed by control set. Keyboard only.
   *
   * Online only set 0 is live and it steers this browser's seat, whichever that
   * is. In hot-seat both are live and the index *is* the seat.
   */
  const targetsRef = useRef<[number, number]>([0.5, 0.5]);
  const sentRef = useRef<[number, number]>([-1, -1]);
  const keysRef = useRef([
    { up: false, down: false },
    { up: false, down: false },
  ]);

  /** Props the draw loop needs, mirrored so the loop never has to restart. */
  const viewRef = useRef({ seat, net, presence, result });
  useEffect(() => {
    viewRef.current = { seat, net, presence, result };
  }, [seat, net, presence, result]);

  const opponentPresent = presence[0] && presence[1];

  // --- keyboard: the only way to steer -------------------------------------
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
      const keys = keysRef.current;
      const key = event.key;
      if (hotseat) {
        // Two people, one keyboard: the halves must not overlap, so the merged
        // scheme below splits into W/S for seat 0 and the arrows for seat 1.
        if (key === "w" || key === "W") keys[0].up = down;
        else if (key === "s" || key === "S") keys[0].down = down;
        else if (key === "ArrowUp") keys[1].up = down;
        else if (key === "ArrowDown") keys[1].down = down;
        else return;
      } else if (key === "ArrowUp" || key === "w") {
        keys[0].up = down;
      } else if (key === "ArrowDown" || key === "s") {
        keys[0].down = down;
      } else {
        return;
      }
      // Only once we know it's a paddle key, so the page still scrolls otherwise.
      event.preventDefault();
    };

    const onDown = (event: KeyboardEvent) => set(event, true);
    const onUp = (event: KeyboardEvent) => set(event, false);
    // A lost focus leaves keys stuck down otherwise, and the paddle slides away.
    const onBlur = () => {
      keysRef.current = [
        { up: false, down: false },
        { up: false, down: false },
      ];
    };

    window.addEventListener("keydown", onDown, { passive: false });
    window.addEventListener("keyup", onUp);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("keydown", onDown);
      window.removeEventListener("keyup", onUp);
      window.removeEventListener("blur", onBlur);
    };
  }, [hotseat]);

  // --- the draw loop -------------------------------------------------------
  useEffect(() => {
    const canvas = canvasRef.current;
    const host = hostRef.current;
    if (!canvas || !host) return;

    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    /** Which control sets are live: one browser, one seat — unless hot-seat. */
    const sets: readonly (0 | 1)[] = hotseat ? [0, 1] : [0];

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

      // --- input: held keys slide the target at a fixed rate ----------------
      const keys = keysRef.current;
      const targets = targetsRef.current;
      const sent = sentRef.current;
      for (const i of sets) {
        const held = keys[i];
        if (held.up !== held.down) {
          targets[i] = clamp01(targets[i] + (held.down ? 1 : -1) * KEY_SPEED * elapsed);
        }
        if (targets[i] === sent[i]) continue;
        sent[i] = targets[i];
        // Online the seat is implicit — this browser only ever speaks for itself.
        if (hotseat) setInput({ paddle: targets[i] }, i);
        else setInput({ paddle: targets[i] });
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

      // --- net status, small and out of the way. Hot-seat has no wire, and a
      // --- reassuring "p2p 0ms" would be a lie, so it says nothing. ---------
      if (!hotseat) {
        ctx.textAlign = "left";
        ctx.fillStyle = MUTED;
        ctx.font = `500 14px ${MONO}`;
        const rtt = view.net.rttMs !== null ? `  ${Math.round(view.net.rttMs)}ms` : "";
        ctx.fillText(`${view.net.mode}${rtt}`, 18, FIELD_H - 20);
      }

      // --- paddles ----------------------------------------------------------
      for (const s of [0, 1] as const) {
        const x = s === 0 ? PADDLE_INSET : FIELD_W - PADDLE_INSET - PADDLE_W;
        const y = world.paddles[s] - PADDLE_HALF;

        ctx.fillStyle = seatColor(s);
        ctx.fillRect(x, y, PADDLE_W, PADDLE_H);
        ctx.strokeStyle = INK;
        ctx.lineWidth = 3;
        ctx.strokeRect(x + 1.5, y + 1.5, PADDLE_W - 3, PADDLE_H - 3);

        // Hot-seat has no "you" — both paddles are on this keyboard, so each
        // wears the keys that drive it instead of the affordance ring.
        if (hotseat || s === me) {
          ctx.font = `700 15px ${SANS}`;
          ctx.textAlign = "center";
          const labelY = Math.min(Math.max(y - 18, 28), FIELD_H - 14);
          if (hotseat) {
            ctx.fillStyle = seatColor(s);
            ctx.fillText(s === 0 ? "W / S" : "↑ / ↓", x + PADDLE_W / 2, labelY);
          } else {
            ctx.strokeStyle = ACCENT;
            ctx.lineWidth = 3;
            ctx.strokeRect(x - 6, y - 6, PADDLE_W + 12, PADDLE_H + 12);
            ctx.fillStyle = ACCENT;
            ctx.fillText("YOU", x + PADDLE_W / 2, labelY);
          }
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
          hotseat
            ? `SERVING TO PLAYER ${world.serveTo + 1}`
            : world.serveTo === me
              ? "SERVING TO YOU"
              : "SERVING TO OPPONENT",
          FIELD_W / 2,
          FIELD_H / 2 + 156
        );
      }

      // --- overlays. Hot-seat never waits: both seats are here from frame one.
      if (!hotseat && (!view.presence[0] || !view.presence[1])) {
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
            hotseat
              ? `player ${winner + 1} wins`
              : winner === me
                ? "you win"
                : "you lose",
            hotseat
              ? `${world.scores[0]} – ${world.scores[1]}`
              : `${world.scores[me]} – ${world.scores[them]}`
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
  }, [hotseat, setInput, worldRef]);

  const status = hotseat
    ? result.over
      ? `Player ${(result.winner ?? 0) + 1} took the table`
      : "Red steers with W and S · blue with ↑ and ↓"
    : !opponentPresent
      ? "Waiting for the other seat"
      : result.over
        ? result.winner === seat
          ? "You took the table"
          : "Your opponent took the table"
        : "Steer your paddle with ↑ and ↓";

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
            aria-label={
              hotseat
                ? "Pong table, two players on one keyboard. Red on the left steers with W and S; blue on the right steers with the up and down arrow keys."
                : `Pong table. You are seat ${seat + 1}, ${
                    seat === 0 ? "red on the left" : "blue on the right"
                  }. Steer with the up and down arrow keys.`
            }
            role="img"
            className="block h-full w-full"
            style={{ touchAction: "none" }}
          />
        </div>
      </Panel>

      <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
        {hotseat ? (
          <>
            <ControlHint seat={0} keys="W / S to steer" />
            <ControlHint seat={1} keys="↑ / ↓ to steer" />
          </>
        ) : (
          <Eyebrow>↑ ↓ or W / S to steer</Eyebrow>
        )}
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
