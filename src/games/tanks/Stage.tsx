"use client";

import { useEffect, useRef } from "react";
import { Eyebrow, Panel, StatusLine } from "@/components/ui";
import type { PlayerIndex, Seat, StageProps } from "@/games/types";
import {
  FIELD_H,
  FIELD_W,
  MATCH_TICKS,
  MAX_LIVES,
  RELOAD_TICKS,
  SHELL_R,
  SPAWNS,
  TANK_R,
  WALLS,
  type Tank,
  type TanksInput,
  type TanksWorld,
} from "./engine";

/**
 * The arena. Everything inside the frame is drawn by hand at 60fps from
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

const SEAT_COLOR = [P0, P1] as const;
const SEAT_NAME = ["RED", "BLUE"] as const;

const MONO = "ui-monospace, SFMono-Regular, Menlo, monospace";
const SANS = 'system-ui, -apple-system, "Segoe UI", sans-serif';

/** Retina is worth paying for; a 3x phone buffer is not. */
const MAX_DPR = 2;
/** Keyboard turret traverse, rad/sec. Roughly the engine's own slew rate. */
const KEY_AIM_SPEED = 2.6;

type Held = {
  fwd: boolean;
  back: boolean;
  left: boolean;
  right: boolean;
  aimCcw: boolean;
  aimCw: boolean;
  fireKey: boolean;
  firePointer: boolean;
};

/** Pointer position in canvas CSS pixels, converted to field units at draw time. */
type Pointer = { x: number; y: number } | null;

function wrap(a: number): number {
  let x = a;
  while (x > Math.PI) x -= Math.PI * 2;
  while (x <= -Math.PI) x += Math.PI * 2;
  return x;
}

function clock(ticksLeft: number): string {
  const s = Math.max(0, Math.ceil(ticksLeft / 60));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/** A centred block of text on a card, square-cornered and ruled. Used for both overlays. */
function plaque(ctx: CanvasRenderingContext2D, title: string, sub: string | null, tint: string) {
  const w = 520;
  const h = sub === null ? 104 : 148;
  const x = (FIELD_W - w) / 2;
  const y = (FIELD_H - h) / 2;

  ctx.fillStyle = "rgba(20, 19, 16, 0.55)";
  ctx.fillRect(0, 0, FIELD_W, FIELD_H);

  ctx.fillStyle = CARD;
  ctx.fillRect(x, y, w, h);
  ctx.lineWidth = 4;
  ctx.strokeStyle = INK;
  ctx.strokeRect(x + 2, y + 2, w - 4, h - 4);
  ctx.fillStyle = tint;
  ctx.fillRect(x, y, w, 10);

  ctx.textAlign = "center";
  ctx.textBaseline = "alphabetic";
  ctx.fillStyle = INK;
  ctx.font = `700 38px ${SANS}`;
  ctx.fillText(title, FIELD_W / 2, y + (sub === null ? 70 : 78));

  if (sub !== null) {
    ctx.fillStyle = MUTED;
    ctx.font = `500 19px ${SANS}`;
    ctx.fillText(sub, FIELD_W / 2, y + 114);
  }
}

export default function TanksStage({
  worldRef,
  seat,
  setInput,
  net,
  players,
  presence,
  result,
}: StageProps<TanksWorld, TanksInput>) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  const heldRef = useRef<Held>({
    fwd: false,
    back: false,
    left: false,
    right: false,
    aimCcw: false,
    aimCw: false,
    fireKey: false,
    firePointer: false,
  });
  const pointerRef = useRef<Pointer>(null);
  /**
   * Which device last laid the gun. The pointer wins the moment it moves, and
   * Q/E take it back — so a mouse player never fights a stale keyboard bearing
   * and a trackpad-less player is never stuck.
   */
  const aimModeRef = useRef<"none" | "pointer" | "keys">("none");
  /** The keyboard's own bearing, integrated here rather than in the engine. */
  const keyAimRef = useRef(0);

  /** Chrome the draw loop needs but that changes at React's pace, not 60fps. */
  const hudRef = useRef({ seat, net, players, presence, result });
  useEffect(() => {
    hudRef.current = { seat, net, players, presence, result };
  }, [seat, net, players, presence, result]);

  const opponentHere = presence[seat === 0 ? 1 : 0];

  /* ------------------------------- keyboard ------------------------------- */

  useEffect(() => {
    const held = heldRef.current;

    const isTyping = (target: EventTarget | null) =>
      target instanceof HTMLElement &&
      (target.isContentEditable ||
        target.tagName === "INPUT" ||
        target.tagName === "TEXTAREA" ||
        target.tagName === "SELECT");

    const set = (event: KeyboardEvent, down: boolean) => {
      if (isTyping(event.target)) return;
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      switch (event.code) {
        case "ArrowUp":
        case "KeyW":
          held.fwd = down;
          break;
        case "ArrowDown":
        case "KeyS":
          held.back = down;
          break;
        case "ArrowLeft":
        case "KeyA":
          held.left = down;
          break;
        case "ArrowRight":
        case "KeyD":
          held.right = down;
          break;
        case "KeyQ":
          held.aimCcw = down;
          if (down) aimModeRef.current = "keys";
          break;
        case "KeyE":
          held.aimCw = down;
          if (down) aimModeRef.current = "keys";
          break;
        case "Space":
          held.fireKey = down;
          break;
        default:
          return;
      }
      // Only once we know it's a game key, so the page still scrolls otherwise.
      event.preventDefault();
    };

    const onDown = (event: KeyboardEvent) => {
      // A held key repeats; the state is already set, but the page must still
      // not scroll underneath it.
      if (event.repeat) {
        if (event.code === "Space" || event.code.startsWith("Arrow")) event.preventDefault();
        return;
      }
      set(event, true);
    };
    const onUp = (event: KeyboardEvent) => set(event, false);

    // Releasing everything on blur stops a held throttle sticking when the
    // window loses focus mid-drive.
    const onBlur = () => {
      held.fwd = false;
      held.back = false;
      held.left = false;
      held.right = false;
      held.aimCcw = false;
      held.aimCw = false;
      held.fireKey = false;
      held.firePointer = false;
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

  /* -------------------------------- pointer ------------------------------- */

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const held = heldRef.current;

    const track = (event: PointerEvent) => {
      const rect = canvas.getBoundingClientRect();
      pointerRef.current = { x: event.clientX - rect.left, y: event.clientY - rect.top };
      aimModeRef.current = "pointer";
    };

    const onMove = (event: PointerEvent) => track(event);
    const onDown = (event: PointerEvent) => {
      track(event);
      held.firePointer = true;
      // Keeps the drag alive if the pointer wanders off the canvas mid-burst.
      canvas.setPointerCapture(event.pointerId);
      event.preventDefault();
    };
    const onUp = (event: PointerEvent) => {
      held.firePointer = false;
      if (canvas.hasPointerCapture(event.pointerId)) canvas.releasePointerCapture(event.pointerId);
    };
    const onLeave = () => {
      pointerRef.current = null;
      held.firePointer = false;
    };

    canvas.addEventListener("pointermove", onMove);
    canvas.addEventListener("pointerdown", onDown);
    canvas.addEventListener("pointerup", onUp);
    canvas.addEventListener("pointercancel", onUp);
    canvas.addEventListener("pointerleave", onLeave);
    return () => {
      canvas.removeEventListener("pointermove", onMove);
      canvas.removeEventListener("pointerdown", onDown);
      canvas.removeEventListener("pointerup", onUp);
      canvas.removeEventListener("pointercancel", onUp);
      canvas.removeEventListener("pointerleave", onLeave);
    };
  }, []);

  /* ------------------------------- draw loop ------------------------------ */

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

    const text = (
      s: string,
      x: number,
      y: number,
      color: string,
      size: number,
      align: CanvasTextAlign = "left",
      weight = "600",
      font = SANS
    ) => {
      ctx.fillStyle = color;
      ctx.font = `${weight} ${size}px ${font}`;
      ctx.textAlign = align;
      ctx.textBaseline = "alphabetic";
      ctx.fillText(s, x, y);
    };

    const drawTank = (t: Tank, idx: PlayerIndex, tick: number, mine: boolean) => {
      const color = SEAT_COLOR[idx];
      // Spawn protection blinks rather than tinting, so the seat colour never lies.
      const ghost = t.invuln > 0 && tick % 12 < 6;

      ctx.save();
      ctx.translate(t.x, t.y);
      ctx.rotate(t.hull);
      ctx.fillStyle = INK;
      ctx.fillRect(-15, -14, 30, 5);
      ctx.fillRect(-15, 9, 30, 5);
      if (ghost) {
        ctx.strokeStyle = color;
        ctx.lineWidth = 3;
        ctx.strokeRect(-12.5, -8.5, 25, 17);
      } else {
        ctx.fillStyle = color;
        ctx.fillRect(-14, -10, 28, 20);
        ctx.strokeStyle = INK;
        ctx.lineWidth = 2.5;
        ctx.strokeRect(-12.75, -8.75, 25.5, 17.5);
      }
      ctx.restore();

      ctx.save();
      ctx.translate(t.x, t.y);
      ctx.rotate(t.turret);
      ctx.strokeStyle = INK;
      ctx.lineWidth = 5;
      ctx.lineCap = "butt";
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.lineTo(26, 0);
      ctx.stroke();
      if (!ghost) {
        ctx.fillStyle = color;
        ctx.fillRect(-8, -8, 16, 16);
        ctx.strokeStyle = INK;
        ctx.lineWidth = 2.5;
        ctx.strokeRect(-6.75, -6.75, 13.5, 13.5);
      }
      ctx.restore();

      if (mine) {
        // Your hull wears the affordance colour so you never hunt for it.
        ctx.strokeStyle = ACCENT;
        ctx.lineWidth = 2.5;
        ctx.strokeRect(t.x - TANK_R - 6, t.y - TANK_R - 6, (TANK_R + 6) * 2, (TANK_R + 6) * 2);
        text("YOU", t.x, t.y - TANK_R - 14, ACCENT, 13, "center", "700");
      }
    };

    const drawDown = (t: Tank, idx: PlayerIndex) => {
      const spawn = SPAWNS[idx];
      ctx.strokeStyle = SEAT_COLOR[idx];
      ctx.lineWidth = 2;
      ctx.setLineDash([6, 5]);
      ctx.strokeRect(spawn.x - TANK_R, spawn.y - TANK_R, TANK_R * 2, TANK_R * 2);
      ctx.setLineDash([]);
      if (t.lives > 0) {
        text(String(Math.ceil(t.respawn / 60)), spawn.x, spawn.y - TANK_R - 10, INK, 18, "center", "700", MONO);
      }
    };

    const drawHud = (world: TanksWorld, me: Seat) => {
      for (let i = 0; i < 2; i++) {
        const idx: PlayerIndex = i === 0 ? 0 : 1;
        const t = world.tanks[idx];
        const right = idx === 1;
        const edge = right ? FIELD_W - 26 : 26;
        const color = SEAT_COLOR[idx];
        const meta = hudRef.current.players[idx];
        const who = meta ? meta.name.slice(0, 12) : "open seat";

        text(
          `${SEAT_NAME[idx]} · ${who}${idx === me ? " (you)" : ""}`.toUpperCase(),
          edge,
          26,
          INK,
          11,
          right ? "right" : "left"
        );

        for (let l = 0; l < MAX_LIVES; l++) {
          const lx = right ? edge - 13 - l * 17 : edge + l * 17;
          if (l < t.lives) {
            ctx.fillStyle = color;
            ctx.fillRect(lx, 34, 13, 13);
          } else {
            ctx.strokeStyle = FAINT;
            ctx.lineWidth = 2;
            ctx.strokeRect(lx + 1, 35, 11, 11);
          }
        }

        // Reload. Both bars are shown: knowing when the other gun is hot is
        // half the duel, and it's symmetric information.
        const barW = MAX_LIVES * 17 - 4;
        const x0 = right ? edge - barW : edge;
        const loaded = 1 - t.reload / RELOAD_TICKS;
        ctx.fillStyle = PAPER;
        ctx.fillRect(x0, 53, barW, 5);
        ctx.fillStyle = t.reload === 0 ? ACCENT : MUTED;
        if (right) ctx.fillRect(x0 + barW * (1 - loaded), 53, barW * loaded, 5);
        else ctx.fillRect(x0, 53, barW * loaded, 5);
        ctx.strokeStyle = INK;
        ctx.lineWidth = 1;
        ctx.strokeRect(x0 - 0.5, 52.5, barW + 1, 6);
      }

      text(clock(MATCH_TICKS - world.tick), FIELD_W / 2, 34, INK, 22, "center", "700", MONO);

      const n = hudRef.current.net;
      const rtt = n.rttMs === null ? "" : ` · ${Math.round(n.rttMs)} ms`;
      text(`${n.mode}${rtt}`, FIELD_W / 2, 52, MUTED, 11, "center", "500", MONO);
    };

    const render = (now: number) => {
      frame = requestAnimationFrame(render);

      const elapsed = last === 0 ? 0 : Math.min((now - last) / 1000, 0.1);
      last = now;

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
      if (!world) return;
      const me = hudRef.current.seat;
      const mine = world.tanks[me];

      const scale = Math.min(cssW / FIELD_W, cssH / FIELD_H);
      const ox = (cssW - FIELD_W * scale) / 2;
      const oy = (cssH - FIELD_H * scale) / 2;

      // --- input ------------------------------------------------------------
      const held = heldRef.current;
      const pointer = pointerRef.current;
      // The crosshair is recomputed from the live hull position every frame, so
      // the gun keeps tracking the cursor while you drive under it.
      const aimAt =
        pointer === null ? null : { x: (pointer.x - ox) / scale, y: (pointer.y - oy) / scale };

      if (held.aimCcw !== held.aimCw) {
        if (aimModeRef.current !== "keys") keyAimRef.current = mine.turret;
        keyAimRef.current = wrap(
          keyAimRef.current + (held.aimCw ? 1 : -1) * KEY_AIM_SPEED * elapsed
        );
        aimModeRef.current = "keys";
      }

      let aim: number | null = null;
      if (aimModeRef.current === "keys") aim = keyAimRef.current;
      else if (aimModeRef.current === "pointer" && aimAt !== null) {
        aim = Math.atan2(aimAt.y - mine.y, aimAt.x - mine.x);
      }

      setInput({
        turn: (held.right ? 1 : 0) - (held.left ? 1 : 0),
        drive: (held.fwd ? 1 : 0) - (held.back ? 1 : 0),
        aim,
        fire: held.fireKey || held.firePointer,
      });

      // --- frame ------------------------------------------------------------
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.fillStyle = CARD;
      ctx.fillRect(0, 0, cssW, cssH);

      ctx.save();
      ctx.translate(ox, oy);
      ctx.scale(scale, scale);
      ctx.beginPath();
      ctx.rect(0, 0, FIELD_W, FIELD_H);
      ctx.clip();

      ctx.fillStyle = PAPER;
      ctx.fillRect(0, 0, FIELD_W, FIELD_H);

      // Background rhythm — a plain hatch, no gradients.
      ctx.strokeStyle = FAINT;
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (let x = 60; x < FIELD_W; x += 60) {
        ctx.moveTo(x + 0.5, 0);
        ctx.lineTo(x + 0.5, FIELD_H);
      }
      for (let y = 60; y < FIELD_H; y += 60) {
        ctx.moveTo(0, y + 0.5);
        ctx.lineTo(FIELD_W, y + 0.5);
      }
      ctx.stroke();

      // Spawn marks.
      ctx.strokeStyle = FAINT;
      ctx.lineWidth = 2;
      for (const s of SPAWNS) ctx.strokeRect(s.x - 20, s.y - 20, 40, 40);

      // Walls and blocks are one system: everything black bounces a shell.
      ctx.fillStyle = INK;
      for (const s of WALLS) ctx.fillRect(s.x, s.y, s.w, s.h);
      for (const s of world.obstacles) ctx.fillRect(s.x, s.y, s.w, s.h);

      ctx.fillStyle = MUTED;
      for (const s of world.sparks) ctx.fillRect(s.x - 1.5, s.y - 1.5, 3, 3);

      // Aim ray: a short dashed reach from your own muzzle. Deliberately stops
      // well short of the wall — it shows where the barrel points, not where
      // the shell ends up. Working that out is the game.
      if (mine.respawn === 0 && aim !== null) {
        const dx = Math.cos(mine.turret);
        const dy = Math.sin(mine.turret);
        ctx.strokeStyle = ACCENT;
        ctx.lineWidth = 2;
        ctx.setLineDash([8, 8]);
        ctx.beginPath();
        ctx.moveTo(mine.x + dx * 30, mine.y + dy * 30);
        ctx.lineTo(mine.x + dx * 120, mine.y + dy * 120);
        ctx.stroke();
        ctx.setLineDash([]);
      }

      // Shells. A shell that has bounced is outlined in the affordance colour:
      // it can now kill anyone, including the tank that fired it.
      for (const b of world.shells) {
        const angle = Math.atan2(b.vy, b.vx);
        ctx.save();
        ctx.translate(b.x, b.y);
        ctx.rotate(angle);
        ctx.strokeStyle = SEAT_COLOR[b.owner];
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(-22, 0);
        ctx.lineTo(-SHELL_R, 0);
        ctx.stroke();
        ctx.fillStyle = b.bounces > 0 ? ACCENT : SEAT_COLOR[b.owner];
        ctx.fillRect(-SHELL_R, -SHELL_R, SHELL_R * 2, SHELL_R * 2);
        ctx.strokeStyle = INK;
        ctx.lineWidth = 2;
        ctx.strokeRect(-SHELL_R + 1, -SHELL_R + 1, SHELL_R * 2 - 2, SHELL_R * 2 - 2);
        ctx.restore();
      }

      for (let i = 0; i < 2; i++) {
        const idx: PlayerIndex = i === 0 ? 0 : 1;
        const t = world.tanks[idx];
        if (t.respawn > 0) drawDown(t, idx);
        else drawTank(t, idx, world.tick, idx === me);
      }

      // Crosshair, last so nothing draws over it.
      if (aimModeRef.current === "pointer" && aimAt !== null) {
        ctx.strokeStyle = ACCENT;
        ctx.lineWidth = 2;
        ctx.strokeRect(aimAt.x - 9, aimAt.y - 9, 18, 18);
        ctx.beginPath();
        ctx.moveTo(aimAt.x - 16, aimAt.y);
        ctx.lineTo(aimAt.x - 11, aimAt.y);
        ctx.moveTo(aimAt.x + 11, aimAt.y);
        ctx.lineTo(aimAt.x + 16, aimAt.y);
        ctx.moveTo(aimAt.x, aimAt.y - 16);
        ctx.lineTo(aimAt.x, aimAt.y - 11);
        ctx.moveTo(aimAt.x, aimAt.y + 11);
        ctx.lineTo(aimAt.x, aimAt.y + 16);
        ctx.stroke();
      }

      drawHud(world, me);

      // --- overlays ---------------------------------------------------------
      const hud = hudRef.current;
      if (!hud.presence[0] || !hud.presence[1]) {
        plaque(ctx, "waiting for opponent", "the arena opens when both seats are filled", ACCENT);
      } else {
        // The world knows first; the server's result is the backstop.
        const winner: PlayerIndex | null = world.over
          ? world.winner
          : hud.result.over
            ? hud.result.winner
            : null;
        if (world.over || hud.result.over) {
          plaque(
            ctx,
            winner === null ? "a draw" : winner === me ? "you win" : "you lose",
            winner === null
              ? "both hulls burning"
              : `${world.tanks[me].lives} – ${world.tanks[me === 0 ? 1 : 0].lives} hulls left`,
            winner === null ? INK : SEAT_COLOR[winner]
          );
        }
      }

      ctx.restore();

      // Field border, drawn in screen space so it stays crisp.
      ctx.strokeStyle = INK;
      ctx.lineWidth = 4;
      ctx.strokeRect(ox + 2, oy + 2, FIELD_W * scale - 4, FIELD_H * scale - 4);
    };

    frame = requestAnimationFrame(render);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
    };
  }, [setInput, worldRef]);

  /* -------------------------------- chrome -------------------------------- */

  const status = !opponentHere
    ? "Waiting for the other seat"
    : result.over
      ? result.winner === null
        ? "Both hulls burning — a draw."
        : result.winner === seat
          ? "The arena is yours."
          : "You're out of hulls."
      : "Three hulls each. Shells bounce twice — including back into you.";

  return (
    <div className="mx-auto flex w-full max-w-[60rem] flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
        <Eyebrow>Tanks</Eyebrow>
        <span className="text-xs text-[var(--muted)]">
          W/S drive · A/D turn the hull · mouse aims, click or space fires · Q/E turn the turret
        </span>
      </div>

      <Panel inset className="p-2">
        <div
          ref={hostRef}
          className="relative w-full"
          style={{ aspectRatio: `${FIELD_W} / ${FIELD_H}`, backgroundColor: FAINT }}
        >
          <canvas
            ref={canvasRef}
            aria-label={`Tank arena. You are seat ${seat + 1}, ${
              seat === 0 ? "red on the left" : "blue on the right"
            }. W and S drive, A and D turn the hull, Q and E turn the turret, space fires.`}
            role="img"
            className="block h-full w-full cursor-crosshair select-none"
            style={{ touchAction: "none" }}
          />
        </div>
      </Panel>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <Eyebrow>Bank shots off the black</Eyebrow>
        <Eyebrow className="text-right">A yellow shell has bounced and will kill anyone</Eyebrow>
      </div>

      <StatusLine tone={result.over ? "good" : opponentHere ? "active" : "idle"}>
        {status}
      </StatusLine>
    </div>
  );
}
