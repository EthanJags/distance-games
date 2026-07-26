"use client";

import { useEffect, useRef } from "react";
import { Eyebrow, Panel, StatusLine } from "@/components/ui";
import type { PlayerMeta, Seat, StageProps } from "@/games/types";
import {
  CAR_LENGTH,
  CAR_WIDTH,
  CHECKPOINTS,
  COUNTDOWN_TICKS,
  CP_COUNT,
  FIELD_H,
  FIELD_W,
  GO_TICKS,
  LAPS,
  TRACK_HALF_W,
  TRACK_PATH,
  displayLap,
  leader,
  type RacingCar,
  type RacingInput,
  type RacingWorld,
} from "./engine";

/**
 * The circuit, drawn by hand at 60fps from `worldRef.current`. React owns only
 * the chrome around the canvas — the world changes far too often to render
 * through it.
 *
 * The camera is fixed on the whole track on purpose. A following camera would
 * read better for one driver and hide the other, and the whole point of racing
 * someone is watching them close.
 *
 * Canvas can't read CSS variables, so the palette is repeated literally.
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

/** The infield readout. Sized and placed to clear the tarmac on every side. */
const HUD = { x: 260, y: 264, w: 440, h: 132 };

type Held = { up: boolean; down: boolean; left: boolean; right: boolean; brake: boolean };

function seatColor(seat: Seat): string {
  return seat === 0 ? P0 : P1;
}

function shortName(player: PlayerMeta | null, seat: Seat): string {
  const raw = player ? player.name : seat === 0 ? "Red" : "Blue";
  return raw.length > 13 ? `${raw.slice(0, 12)}…` : raw;
}

/** A centred plaque on a card, square-cornered and ruled. Used for both overlays. */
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

/** One car: a rectangle facing its heading, with a pale nose so it reads. */
function drawCar(ctx: CanvasRenderingContext2D, car: RacingCar, seat: Seat, mine: boolean) {
  const half = CAR_LENGTH / 2;
  const halfW = CAR_WIDTH / 2;

  ctx.save();
  ctx.translate(car.x, car.y);
  ctx.rotate(car.heading);

  ctx.fillStyle = seatColor(seat);
  ctx.fillRect(-half, -halfW, CAR_LENGTH, CAR_WIDTH);
  ctx.lineWidth = 3;
  ctx.strokeStyle = INK;
  ctx.strokeRect(-half + 1.5, -halfW + 1.5, CAR_LENGTH - 3, CAR_WIDTH - 3);

  // Nose bar: the one mark that says which way this car is pointing.
  ctx.fillStyle = PAPER;
  ctx.fillRect(half - 9, -halfW + 4, 5, CAR_WIDTH - 8);
  ctx.restore();

  // Everything below is axis-aligned so it stays legible however the car spins.
  if (!car.onTrack) {
    ctx.save();
    ctx.strokeStyle = MUTED;
    ctx.lineWidth = 2;
    ctx.setLineDash([5, 5]);
    ctx.beginPath();
    ctx.arc(car.x, car.y, 23, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }

  if (mine) {
    // Your car wears the affordance colour so you never hunt for it.
    ctx.strokeStyle = ACCENT;
    ctx.lineWidth = 3;
    ctx.strokeRect(car.x - 21, car.y - 21, 42, 42);
    ctx.fillStyle = ACCENT;
    ctx.font = `700 16px ${SANS}`;
    ctx.textAlign = "center";
    ctx.textBaseline = "alphabetic";
    ctx.fillText("YOU", car.x, Math.min(Math.max(car.y - 28, 20), FIELD_H - 10));
  }
}

export default function RacingStage({
  worldRef,
  seat,
  setInput,
  net,
  players,
  presence,
  result,
}: StageProps<RacingWorld, RacingInput>) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  /** Held keys live in a ref: the draw loop reads them, React never needs to. */
  const keysRef = useRef<Held>({ up: false, down: false, left: false, right: false, brake: false });

  /** Props the draw loop needs, mirrored so the loop never has to restart. */
  const viewRef = useRef({ seat, net, players, presence, result });
  useEffect(() => {
    viewRef.current = { seat, net, players, presence, result };
  }, [seat, net, players, presence, result]);

  const opponentPresent = presence[0] && presence[1];

  // --- keyboard ------------------------------------------------------------
  useEffect(() => {
    const keys = keysRef.current;

    const publish = () => {
      setInput({
        throttle: (keys.up ? 1 : 0) + (keys.down ? -1 : 0),
        steer: (keys.right ? 1 : 0) + (keys.left ? -1 : 0),
        brake: keys.brake,
      });
    };

    const isTyping = (target: EventTarget | null) =>
      target instanceof HTMLElement &&
      (target.isContentEditable ||
        target.tagName === "INPUT" ||
        target.tagName === "TEXTAREA" ||
        target.tagName === "SELECT");

    /** Arrows and WASD both, and space for the handbrake. */
    const track = (key: string, down: boolean): boolean => {
      switch (key) {
        case "ArrowUp":
        case "w":
        case "W":
          keys.up = down;
          return true;
        case "ArrowDown":
        case "s":
        case "S":
          keys.down = down;
          return true;
        case "ArrowLeft":
        case "a":
        case "A":
          keys.left = down;
          return true;
        case "ArrowRight":
        case "d":
        case "D":
          keys.right = down;
          return true;
        case " ":
          keys.brake = down;
          return true;
        default:
          return false;
      }
    };

    const onDown = (event: KeyboardEvent) => {
      if (isTyping(event.target) || event.metaKey || event.ctrlKey) return;
      if (!track(event.key, true)) return;
      // Only once we know it's a driving key, so the page still scrolls otherwise.
      event.preventDefault();
      publish();
    };

    const onUp = (event: KeyboardEvent) => {
      if (!track(event.key, false)) return;
      event.preventDefault();
      publish();
    };

    /** An unfocused tab must not leave the throttle pinned open. */
    const onBlur = () => {
      keys.up = false;
      keys.down = false;
      keys.left = false;
      keys.right = false;
      keys.brake = false;
      publish();
    };

    window.addEventListener("keydown", onDown, { passive: false });
    window.addEventListener("keyup", onUp);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("keydown", onDown);
      window.removeEventListener("keyup", onUp);
      window.removeEventListener("blur", onBlur);
    };
  }, [setInput]);

  // --- the draw loop -------------------------------------------------------
  useEffect(() => {
    const canvas = canvasRef.current;
    const host = hostRef.current;
    if (!canvas || !host) return;

    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    // The track never moves, so its path is built once and re-stroked each frame.
    const road = new Path2D();
    road.moveTo(TRACK_PATH[0].x, TRACK_PATH[0].y);
    for (let i = 1; i < TRACK_PATH.length; i++) road.lineTo(TRACK_PATH[i].x, TRACK_PATH[i].y);
    road.closePath();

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

      // --- ground -----------------------------------------------------------
      ctx.fillStyle = PAPER;
      ctx.fillRect(0, 0, FIELD_W, FIELD_H);

      // --- the road ---------------------------------------------------------
      ctx.lineJoin = "round";
      ctx.lineCap = "round";

      // Kerbing first, wider than the tarmac: what survives is a dashed yellow
      // rim on both edges once the tarmac is laid over the middle.
      ctx.strokeStyle = ACCENT;
      ctx.lineWidth = TRACK_HALF_W * 2 + 13;
      ctx.setLineDash([24, 24]);
      ctx.stroke(road);
      ctx.setLineDash([]);

      ctx.strokeStyle = INK;
      ctx.lineWidth = TRACK_HALF_W * 2;
      ctx.stroke(road);

      // The racing line, as a road marking.
      ctx.strokeStyle = MUTED;
      ctx.lineWidth = 2;
      ctx.setLineDash([14, 22]);
      ctx.stroke(road);
      ctx.setLineDash([]);

      // --- checkpoints ------------------------------------------------------
      const myNext = world.cars[me].nextCp;
      for (let k = 1; k < CP_COUNT; k++) {
        const gate = CHECKPOINTS[k];
        const live = k === myNext;
        ctx.strokeStyle = live ? ACCENT : MUTED;
        ctx.lineWidth = live ? 5 : 2;
        ctx.beginPath();
        ctx.moveTo(gate.x - gate.nx * TRACK_HALF_W, gate.y - gate.ny * TRACK_HALF_W);
        ctx.lineTo(gate.x + gate.nx * TRACK_HALF_W, gate.y + gate.ny * TRACK_HALF_W);
        ctx.stroke();
      }

      // --- start / finish ---------------------------------------------------
      const line = CHECKPOINTS[0];
      ctx.save();
      ctx.translate(line.x, line.y);
      ctx.rotate(Math.atan2(line.ty, line.tx));
      const cell = TRACK_HALF_W / 4;
      ctx.fillStyle = PAPER;
      for (let row = 0; row < 2; row++) {
        for (let col = 0; col < 8; col++) {
          if ((row + col) % 2 !== 0) continue;
          ctx.fillRect(-cell + row * cell, -TRACK_HALF_W + col * cell, cell, cell);
        }
      }
      ctx.fillStyle = myNext === 0 ? ACCENT : PAPER;
      ctx.fillRect(-cell - 5, -TRACK_HALF_W, 4, TRACK_HALF_W * 2);
      ctx.restore();

      // --- infield readout --------------------------------------------------
      ctx.fillStyle = CARD;
      ctx.fillRect(HUD.x, HUD.y, HUD.w, HUD.h);
      ctx.lineWidth = 4;
      ctx.strokeStyle = INK;
      ctx.strokeRect(HUD.x + 2, HUD.y + 2, HUD.w - 4, HUD.h - 4);
      ctx.fillStyle = ACCENT;
      ctx.fillRect(HUD.x, HUD.y, HUD.w, 10);

      const counting = world.tick <= COUNTDOWN_TICKS + GO_TICKS;
      ctx.textBaseline = "alphabetic";

      if (counting && opponentPresent && !view.result.over) {
        const left = COUNTDOWN_TICKS - world.tick;
        const label = left > 0 ? String(Math.ceil(left / 60)) : "GO";
        ctx.textAlign = "center";
        ctx.fillStyle = INK;
        ctx.font = `700 ${left > 0 ? 78 : 62}px ${MONO}`;
        ctx.fillText(label, HUD.x + HUD.w / 2, HUD.y + 92);
        ctx.fillStyle = MUTED;
        ctx.font = `600 14px ${SANS}`;
        ctx.fillText(
          left > 0 ? `${LAPS} LAPS · HOLD THE LINE` : `${LAPS} LAPS · GREEN FLAG`,
          HUD.x + HUD.w / 2,
          HUD.y + 116
        );
      } else {
        // Dead level is vanishingly rare, and off the line it is the norm —
        // seat 0 holds the badge until somebody actually pulls ahead.
        const ahead: Seat = leader(world) ?? 0;
        for (const s of [0, 1] as const) {
          const car = world.cars[s];
          const rowY = HUD.y + 22 + s * 54;

          ctx.fillStyle = seatColor(s);
          ctx.fillRect(HUD.x + 18, rowY + 12, 16, 16);
          ctx.strokeStyle = INK;
          ctx.lineWidth = 2;
          ctx.strokeRect(HUD.x + 19, rowY + 13, 14, 14);

          ctx.textAlign = "left";
          ctx.fillStyle = INK;
          ctx.font = `600 19px ${SANS}`;
          ctx.fillText(shortName(view.players[s], s), HUD.x + 44, rowY + 26);
          if (s === me) {
            ctx.fillStyle = MUTED;
            ctx.font = `500 13px ${SANS}`;
            ctx.fillText("YOU", HUD.x + 44, rowY + 42);
          }

          ctx.textAlign = "right";
          ctx.fillStyle = INK;
          ctx.font = `700 30px ${MONO}`;
          ctx.fillText(`${displayLap(car)}/${LAPS}`, HUD.x + HUD.w - 62, rowY + 32);
          ctx.fillStyle = MUTED;
          ctx.font = `600 11px ${SANS}`;
          ctx.fillText("LAP", HUD.x + HUD.w - 62, rowY + 45);

          // The running order, and the only place yellow appears in this card.
          const first = s === ahead;
          ctx.fillStyle = first ? ACCENT : PAPER;
          ctx.fillRect(HUD.x + HUD.w - 50, rowY + 8, 32, 32);
          ctx.strokeStyle = INK;
          ctx.lineWidth = 2;
          ctx.strokeRect(HUD.x + HUD.w - 49, rowY + 9, 30, 30);
          ctx.fillStyle = INK;
          ctx.font = `700 18px ${MONO}`;
          ctx.textAlign = "center";
          ctx.fillText(first ? "1" : "2", HUD.x + HUD.w - 34, rowY + 31);
        }
      }

      // --- cars, over everything so they are never lost under the readout ----
      drawCar(ctx, world.cars[them], them, false);
      drawCar(ctx, world.cars[me], me, true);

      // --- net status, small and out of the way -----------------------------
      ctx.textAlign = "left";
      ctx.fillStyle = MUTED;
      ctx.font = `500 14px ${MONO}`;
      const rtt = view.net.rttMs !== null ? `  ${Math.round(view.net.rttMs)}ms` : "";
      ctx.fillText(`${view.net.mode}${rtt}`, 18, FIELD_H - 18);

      // --- overlays ---------------------------------------------------------
      if (!view.presence[0] || !view.presence[1]) {
        plaque(ctx, "waiting for opponent", "the grid forms when both seats are filled");
      } else if (view.result.over) {
        const winner = view.result.winner;
        const flagged = world.cars[winner === null ? me : winner];
        const seconds = (flagged.finishTick - COUNTDOWN_TICKS) / 60;
        plaque(
          ctx,
          winner === null ? "dead heat" : winner === me ? "you win" : "you lose",
          flagged.finishTick >= 0 ? `${LAPS} laps in ${seconds.toFixed(1)}s` : null
        );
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
  }, [opponentPresent, worldRef]);

  const status = !opponentPresent
    ? "Waiting for the other seat"
    : result.over
      ? result.winner === seat
        ? "You took the flag"
        : result.winner === null
          ? "Nothing between you"
          : "Your opponent took the flag"
      : `First to ${LAPS} laps — every checkpoint counts`;

  return (
    <div className="mx-auto w-full max-w-[60rem]">
      <Panel className="block-shadow p-2 sm:p-3">
        <div
          ref={hostRef}
          className="frame-sunken relative w-full"
          style={{ aspectRatio: `${FIELD_W} / ${FIELD_H}`, backgroundColor: FAINT }}
        >
          <canvas
            ref={canvasRef}
            aria-label={`Racing circuit seen from above. You are seat ${seat + 1}, the ${
              seat === 0 ? "red" : "blue"
            } car. Steer with the arrow keys or W A S D, and hold space for the handbrake. First to ${LAPS} laps wins.`}
            role="img"
            className="block h-full w-full"
            style={{ touchAction: "none" }}
          />
        </div>
      </Panel>

      <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
        <Eyebrow>↑ W throttle · ↓ S brake · ← → A D steer · Space handbrake</Eyebrow>
        <Eyebrow>
          Off the tarmac <span className="tabular">=</span> no grip, no speed
        </Eyebrow>
      </div>

      <div className="mt-2">
        <StatusLine tone={result.over ? "good" : opponentPresent ? "idle" : "active"}>
          {status}
        </StatusLine>
      </div>
    </div>
  );
}
