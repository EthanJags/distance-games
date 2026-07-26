"use client";

import { useEffect, useRef } from "react";
import { Eyebrow, Panel, StatusLine } from "@/components/ui";
import type { Seat, StageProps } from "@/games/types";
import {
  BALL_R,
  FIELD_H,
  FIELD_W,
  FLOOR_Y,
  NET_LEFT,
  NET_TOP,
  NET_W,
  RALLY_LIMIT,
  SERVE_TICKS,
  SLIME_R,
  WIN_SCORE,
  type VolleyInput,
  type VolleyWorld,
} from "./engine";

/**
 * The court. Everything inside the frame is drawn by hand at 60fps from
 * `worldRef.current` — React never sees the world, it only owns the chrome
 * around the canvas.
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

/** Retina is worth paying for; a 3x phone buffer is not. */
const MAX_DPR = 2;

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
 * A slime: the flat-bottomed dome, ruled in ink, with one eye pointed across
 * the net. Round is allowed here — it is genuinely a disc, and the arc of the
 * dome is the thing you are aiming with.
 */
function drawSlime(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  seat: Seat,
  mine: boolean
) {
  ctx.beginPath();
  ctx.arc(x, y, SLIME_R, Math.PI, Math.PI * 2);
  ctx.closePath();
  ctx.fillStyle = seatColor(seat);
  ctx.fill();
  ctx.lineWidth = 4;
  ctx.strokeStyle = INK;
  ctx.stroke();

  const facing = seat === 0 ? 1 : -1;
  ctx.beginPath();
  ctx.arc(x + facing * 20, y - 28, 7, 0, Math.PI * 2);
  ctx.fillStyle = CARD;
  ctx.fill();
  ctx.lineWidth = 3;
  ctx.strokeStyle = INK;
  ctx.stroke();

  if (mine) {
    // Your slime wears the affordance colour so you never hunt for it.
    ctx.beginPath();
    ctx.arc(x, y, SLIME_R + 7, Math.PI, Math.PI * 2);
    ctx.lineWidth = 3;
    ctx.strokeStyle = ACCENT;
    ctx.stroke();

    ctx.fillStyle = ACCENT;
    ctx.font = `700 15px ${SANS}`;
    ctx.textAlign = "center";
    ctx.fillText("YOU", x, Math.max(y - SLIME_R - 20, 28));
  }
}

export default function VolleyStage({
  worldRef,
  seat,
  setInput,
  net,
  presence,
  result,
}: StageProps<VolleyWorld, VolleyInput>) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  /** This browser's held keys. The only way to play. */
  const keysRef = useRef({ left: false, right: false, jump: false });
  const sentRef = useRef({ left: false, right: false, jump: false });

  /** Props the draw loop needs, mirrored so the loop never has to restart. */
  const viewRef = useRef({ seat, net, presence, result });
  useEffect(() => {
    viewRef.current = { seat, net, presence, result };
  }, [seat, net, presence, result]);

  const opponentPresent = presence[0] && presence[1];

  // --- keyboard ------------------------------------------------------------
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
      const key = event.key;
      if (key === "ArrowLeft" || key === "a" || key === "A") {
        keysRef.current.left = down;
      } else if (key === "ArrowRight" || key === "d" || key === "D") {
        keysRef.current.right = down;
      } else if (key === "ArrowUp" || key === "w" || key === "W" || key === " ") {
        keysRef.current.jump = down;
      } else {
        return;
      }
      // Only once we know it's a game key, so the page still scrolls otherwise.
      event.preventDefault();
    };

    const onDown = (event: KeyboardEvent) => set(event, true);
    const onUp = (event: KeyboardEvent) => set(event, false);
    // A lost focus leaves keys stuck down otherwise, and the slime walks off.
    const onBlur = () => {
      keysRef.current = { left: false, right: false, jump: false };
    };

    window.addEventListener("keydown", onDown, { passive: false });
    window.addEventListener("keyup", onUp);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("keydown", onDown);
      window.removeEventListener("keyup", onUp);
      window.removeEventListener("blur", onBlur);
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

    const render = () => {
      frame = requestAnimationFrame(render);

      // --- input: publish only on a change, not sixty times a second --------
      const keys = keysRef.current;
      const sent = sentRef.current;
      if (keys.left !== sent.left || keys.right !== sent.right || keys.jump !== sent.jump) {
        sentRef.current = { ...keys };
        setInput({ ...keys });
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

      // --- court ------------------------------------------------------------
      ctx.fillStyle = PAPER;
      ctx.fillRect(0, 0, FIELD_W, FIELD_H);

      // The halves are named by tone, not by fill: whose floor it is matters.
      ctx.fillStyle = FAINT;
      ctx.fillRect(0, FLOOR_Y - 10, FIELD_W, 10);
      for (const s of [0, 1] as const) {
        ctx.fillStyle = seatColor(s);
        const x = s === 0 ? 0 : FIELD_W / 2;
        ctx.fillRect(x, FLOOR_Y - 4, FIELD_W / 2, 4);
      }

      // --- net --------------------------------------------------------------
      ctx.fillStyle = INK;
      ctx.fillRect(NET_LEFT, NET_TOP, NET_W, FLOOR_Y - NET_TOP);
      ctx.fillStyle = ACCENT;
      ctx.fillRect(NET_LEFT, NET_TOP, NET_W, 10);

      // --- score ------------------------------------------------------------
      ctx.textBaseline = "alphabetic";
      ctx.font = `700 84px ${MONO}`;
      ctx.textAlign = "right";
      ctx.fillStyle = P0;
      ctx.fillText(String(world.scores[0]), FIELD_W / 2 - 34, 96);
      ctx.textAlign = "left";
      ctx.fillStyle = P1;
      ctx.fillText(String(world.scores[1]), FIELD_W / 2 + 34, 96);

      ctx.font = `600 13px ${SANS}`;
      ctx.textAlign = "center";
      ctx.fillStyle = MUTED;
      ctx.fillText(`FIRST TO ${WIN_SCORE}`, FIELD_W / 2, 124);

      if (world.rally > 0) {
        ctx.fillStyle = MUTED;
        ctx.font = `500 14px ${MONO}`;
        ctx.fillText(`rally ${world.rally}`, FIELD_W / 2, 150);
      }

      // The stalemate clock, shown only once it's close enough to matter.
      const left = RALLY_LIMIT - world.rallyTicks;
      if (world.serveIn === 0 && left <= 60 * 8) {
        ctx.fillStyle = ACCENT;
        ctx.fillRect(FIELD_W / 2 - 52, 162, 104, 22);
        ctx.fillStyle = INK;
        ctx.font = `700 13px ${MONO}`;
        ctx.fillText(`${Math.ceil(left / 60)}s TO PLAY`, FIELD_W / 2, 178);
      }

      // --- net status, small and out of the way -----------------------------
      ctx.textAlign = "left";
      ctx.fillStyle = MUTED;
      ctx.font = `500 14px ${MONO}`;
      const rtt = view.net.rttMs !== null ? `  ${Math.round(view.net.rttMs)}ms` : "";
      ctx.fillText(`${view.net.mode}${rtt}`, 18, 30);

      // The ball's mark on the floor — where it lands is the whole question, so
      // it gets a tick. Drawn under the slimes, which is also where it belongs.
      ctx.fillStyle = FAINT;
      ctx.fillRect(world.ball.x - BALL_R, FLOOR_Y - 18, BALL_R * 2, 5);

      // --- slimes -----------------------------------------------------------
      for (const s of [0, 1] as const) {
        drawSlime(ctx, world.slimes[s].x, world.slimes[s].y, s, s === me);
      }

      // --- ball. Round, because it is; yellow, because it's never a player. --
      ctx.beginPath();
      ctx.arc(world.ball.x, world.ball.y, BALL_R, 0, Math.PI * 2);
      ctx.fillStyle = ACCENT;
      ctx.fill();
      ctx.lineWidth = 3;
      ctx.strokeStyle = world.lastHit === null ? INK : seatColor(world.lastHit);
      ctx.stroke();

      // --- serve countdown --------------------------------------------------
      if (world.serveIn > 0) {
        const count = Math.ceil(world.serveIn / (SERVE_TICKS / 3));
        const cx = world.ball.x;
        ctx.fillStyle = ACCENT;
        ctx.fillRect(cx - 27, world.ball.y + 34, 54, 54);
        ctx.fillStyle = INK;
        ctx.font = `700 34px ${MONO}`;
        ctx.textAlign = "center";
        ctx.fillText(String(count), cx, world.ball.y + 74);

        ctx.fillStyle = MUTED;
        ctx.font = `600 13px ${SANS}`;
        ctx.fillText(
          world.serveTo === me ? "YOUR SERVE" : "OPPONENT'S SERVE",
          cx,
          world.ball.y + 114
        );
      }

      // --- overlays ---------------------------------------------------------
      if (!view.presence[0] || !view.presence[1]) {
        plaque(ctx, "waiting for opponent", "the court opens when both seats are filled");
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
        ? "You took the match"
        : "Your opponent took the match"
      : "Don't let it land on your side";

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
            aria-label={`Slime volleyball court. You are seat ${seat + 1}, ${
              seat === 0 ? "red on the left" : "blue on the right"
            }. Move with the left and right arrow keys and jump with up.`}
            role="img"
            className="block h-full w-full"
            style={{ touchAction: "none" }}
          />
        </div>
      </Panel>

      <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
        <Eyebrow>← → or A / D to move · ↑ W or space to jump</Eyebrow>
        <Eyebrow>Hit off the shoulder for a flat, fast return</Eyebrow>
      </div>

      <div className="mt-2">
        <StatusLine tone={result.over ? "good" : opponentPresent ? "idle" : "active"}>
          {status}
        </StatusLine>
      </div>
    </div>
  );
}
