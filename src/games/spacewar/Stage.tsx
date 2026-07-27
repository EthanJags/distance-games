"use client";

import { useEffect, useRef } from "react";
import { Eyebrow, Panel, StatusLine } from "@/components/ui";
import type { PlayerIndex, StageProps } from "@/games/types";
import {
  FIELD_H,
  FIELD_W,
  HYPER_COOL_TICKS,
  MATCH_TICKS,
  MAX_FUEL,
  MAX_LIVES,
  SHIP_R,
  SPAWNS,
  STAR_HAZARD_R,
  STAR_R,
  STAR_X,
  STAR_Y,
  TORPEDO_R,
  type Ship,
  type SpacewarInput,
  type SpacewarWorld,
} from "./engine";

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

const FONT = 'ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif';

/** The gravity guides: three rings, the middle one the orbit both seats open in. */
const GUIDE_RINGS = [125, 250, 375];

type Held = { left: boolean; right: boolean; thrust: boolean; fire: boolean; hyper: boolean };
type View = { scale: number; ox: number; oy: number };

function blankHeld(): Held {
  return { left: false, right: false, thrust: false, fire: false, hyper: false };
}

function clock(ticks: number): string {
  const s = Math.max(0, Math.ceil(ticks / 60));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

export default function SpacewarStage({
  worldRef,
  seat,
  setInput,
  hotseat,
  net,
  players,
  presence,
  result,
}: StageProps<SpacewarWorld, SpacewarInput>) {
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  // One entry per seat. Online only [0] is ever written — this browser is one
  // ship — but hot-seat drives both from the two halves of the keyboard.
  const heldRef = useRef<[Held, Held]>([blankHeld(), blankHeld()]);
  const viewRef = useRef<View>({ scale: 1, ox: 0, oy: 0 });
  const resizeRef = useRef(true);

  // Chrome the draw loop needs but that changes at React's pace, not 60fps.
  const hudRef = useRef({ net, players, presence, result, hotseat });
  useEffect(() => {
    hudRef.current = { net, players, presence, result, hotseat };
  });

  /* ------------------------------- input ------------------------------- */

  useEffect(() => {
    const [red, blue] = heldRef.current;

    /** Online this browser is one ship, so both clusters fly it. */
    const onKey = (e: KeyboardEvent, down: boolean) => {
      switch (e.code) {
        case "ArrowLeft":
        case "KeyA":
          if (e.code === "ArrowLeft") e.preventDefault();
          red.left = down;
          break;
        case "ArrowRight":
        case "KeyD":
          if (e.code === "ArrowRight") e.preventDefault();
          red.right = down;
          break;
        case "ArrowUp":
        case "KeyW":
          if (e.code !== "KeyW") e.preventDefault();
          red.thrust = down;
          break;
        // Space is the trigger, and always preventDefaults — otherwise the page
        // scrolls on every torpedo.
        case "Space":
          e.preventDefault();
          red.fire = down;
          break;
        case "KeyH":
        case "ShiftLeft":
        case "ShiftRight":
          red.hyper = down;
          break;
        case "ArrowDown":
          e.preventDefault();
          break;
        default:
          break;
      }
    };

    /**
     * Hot-seat: the same two clusters, split down the middle. Red flies with
     * WASD, blue with the arrows, and neither may reach the other's keys.
     * Everything bound preventDefaults, so space and the arrows never scroll
     * the page out from under a duel.
     */
    const onSplitKey = (e: KeyboardEvent, down: boolean) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      switch (e.code) {
        case "KeyA":
          red.left = down;
          break;
        case "KeyD":
          red.right = down;
          break;
        case "KeyW":
          red.thrust = down;
          break;
        case "Space":
          red.fire = down;
          break;
        case "KeyQ":
        case "ShiftLeft":
          red.hyper = down;
          break;
        case "ArrowLeft":
          blue.left = down;
          break;
        case "ArrowRight":
          blue.right = down;
          break;
        case "ArrowUp":
          blue.thrust = down;
          break;
        case "ShiftRight":
        case "Slash":
          blue.fire = down;
          break;
        case "Period":
        case "Comma":
          blue.hyper = down;
          break;
        // Neither retro-thrusts, but both would scroll.
        case "KeyS":
        case "ArrowDown":
          break;
        default:
          return;
      }
      e.preventDefault();
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (hotseat) {
        onSplitKey(e, true);
        return;
      }
      if (e.repeat) {
        if (e.code === "Space" || e.code.startsWith("Arrow")) e.preventDefault();
        return;
      }
      onKey(e, true);
    };
    const onKeyUp = (e: KeyboardEvent) => (hotseat ? onSplitKey(e, false) : onKey(e, false));

    // Releasing everything on blur stops a held burn from running the tank dry
    // while the window is in the background.
    const onBlur = () => {
      for (const h of [red, blue]) Object.assign(h, blankHeld());
    };

    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", onBlur);

    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", onBlur);
    };
  }, [hotseat]);

  /* ------------------------------ draw loop ----------------------------- */

  useEffect(() => {
    const canvas = canvasRef.current;
    const wrap = wrapRef.current;
    if (!canvas || !wrap) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    let frame = 0;
    let dpr = 1;
    let cssW = 1;
    let cssH = 1;

    const observer = new ResizeObserver(() => {
      resizeRef.current = true;
    });
    observer.observe(wrap);

    const applySize = () => {
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      cssW = Math.max(1, wrap.clientWidth);
      cssH = Math.max(1, wrap.clientHeight);
      canvas.width = Math.round(cssW * dpr);
      canvas.height = Math.round(cssH * dpr);
      canvas.style.width = `${cssW}px`;
      canvas.style.height = `${cssH}px`;
      const scale = Math.min(cssW / FIELD_W, cssH / FIELD_H);
      viewRef.current = {
        scale,
        ox: (cssW - FIELD_W * scale) / 2,
        oy: (cssH - FIELD_H * scale) / 2,
      };
    };

    const text = (
      s: string,
      x: number,
      y: number,
      color: string,
      size: number,
      align: CanvasTextAlign = "left",
      weight = "600",
    ) => {
      ctx.fillStyle = color;
      ctx.font = `${weight} ${size}px ${FONT}`;
      ctx.textAlign = align;
      ctx.textBaseline = "alphabetic";
      ctx.fillText(s, x, y);
    };

    const panel = (x: number, y: number, w: number, h: number) => {
      ctx.fillStyle = CARD;
      ctx.fillRect(x, y, w, h);
      ctx.strokeStyle = INK;
      ctx.lineWidth = 3;
      ctx.strokeRect(x + 1.5, y + 1.5, w - 3, h - 3);
    };

    const ring = (r: number, color: string, width: number, dash: number[]) => {
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      ctx.setLineDash(dash);
      ctx.beginPath();
      ctx.arc(STAR_X, STAR_Y, r, 0, Math.PI * 2);
      ctx.stroke();
      ctx.setLineDash([]);
    };

    /**
     * The field loops, so anything near an edge is also just off the opposite
     * one. Painting the ghost copies is the only way the wrap reads as a wrap
     * rather than as things blinking out of existence.
     */
    const wrapped = (x: number, y: number, r: number, paint: (px: number, py: number) => void) => {
      const xs = x < r ? [x, x + FIELD_W] : x > FIELD_W - r ? [x, x - FIELD_W] : [x];
      const ys = y < r ? [y, y + FIELD_H] : y > FIELD_H - r ? [y, y - FIELD_H] : [y];
      for (const px of xs) for (const py of ys) paint(px, py);
    };

    const drawShip = (s: Ship, idx: PlayerIndex) => {
      wrapped(s.x, s.y, SHIP_R + 26, (px, py) => {
        ctx.save();
        ctx.translate(px, py);
        ctx.rotate(s.heading);

        // Exhaust first, so the hull sits on top of its own plume.
        if (s.burn > 0) {
          ctx.fillStyle = ACCENT;
          ctx.beginPath();
          ctx.moveTo(-SHIP_R - 12, 0);
          ctx.lineTo(-SHIP_R + 1, -6);
          ctx.lineTo(-SHIP_R + 1, 6);
          ctx.closePath();
          ctx.fill();
        }

        ctx.beginPath();
        ctx.moveTo(SHIP_R + 4, 0);
        ctx.lineTo(-SHIP_R + 2, -SHIP_R + 1);
        ctx.lineTo(-SHIP_R + 7, 0);
        ctx.lineTo(-SHIP_R + 2, SHIP_R - 1);
        ctx.closePath();

        // Spawn protection blinks the hull to hollow rather than hiding it.
        if (s.invuln > 0 && s.invuln % 10 < 5) {
          ctx.strokeStyle = SEAT_COLOR[idx];
          ctx.lineWidth = 2.5;
          ctx.stroke();
        } else {
          ctx.fillStyle = SEAT_COLOR[idx];
          ctx.fill();
          ctx.strokeStyle = INK;
          ctx.lineWidth = 2.5;
          ctx.stroke();
        }
        ctx.restore();

        // In hot-seat both hulls are "yours", so the marker would say nothing.
        if (idx === seat && !hudRef.current.hotseat) {
          // Your hull wears the affordance colour so you never hunt for it.
          ctx.strokeStyle = ACCENT;
          ctx.lineWidth = 2.5;
          ctx.beginPath();
          ctx.arc(px, py, SHIP_R + 8, 0, Math.PI * 2);
          ctx.stroke();
        }
      });
    };

    const drawDown = (s: Ship, idx: PlayerIndex) => {
      const spawn = SPAWNS[idx];
      ctx.strokeStyle = SEAT_COLOR[idx];
      ctx.lineWidth = 2;
      ctx.setLineDash([6, 5]);
      ctx.beginPath();
      ctx.arc(spawn.x, spawn.y, SHIP_R + 4, 0, Math.PI * 2);
      ctx.stroke();
      ctx.setLineDash([]);
      if (s.lives > 0) {
        text(`${Math.ceil(s.respawn / 60)}`, spawn.x, spawn.y - SHIP_R - 14, INK, 18, "center", "700");
      }
    };

    const drawHud = (world: SpacewarWorld) => {
      const barW = 168;
      const barH = 11;
      for (let i = 0; i < 2; i++) {
        const idx: PlayerIndex = i === 0 ? 0 : 1;
        const s = world.ships[idx];
        const right = idx === 1;
        const edge = right ? FIELD_W - 26 : 26;
        const x0 = right ? edge - barW : edge;
        const color = SEAT_COLOR[idx];
        const meta = hudRef.current.players[idx];
        const who = meta ? meta.name.slice(0, 12) : "open seat";
        const mine = idx === seat && !hudRef.current.hotseat;
        const label = `${SEAT_NAME[idx]} · ${who}${mine ? " (you)" : ""}`;

        text(label.toUpperCase(), edge, 24, INK, 11, right ? "right" : "left");

        for (let l = 0; l < MAX_LIVES; l++) {
          const lx = right ? edge - 11 - l * 15 : edge + l * 15;
          if (l < s.lives) {
            ctx.fillStyle = color;
            ctx.fillRect(lx, 32, 11, 11);
          } else {
            ctx.strokeStyle = FAINT;
            ctx.lineWidth = 2;
            ctx.strokeRect(lx + 1, 33, 9, 9);
          }
        }

        // Fuel. Yellow because it's an affordance — how much manoeuvre is left.
        ctx.fillStyle = CARD;
        ctx.fillRect(x0, 52, barW, barH);
        const frac = Math.max(0, Math.min(1, s.fuel / MAX_FUEL));
        ctx.fillStyle = ACCENT;
        if (right) ctx.fillRect(x0 + barW * (1 - frac), 52, barW * frac, barH);
        else ctx.fillRect(x0, 52, barW * frac, barH);
        ctx.strokeStyle = INK;
        ctx.lineWidth = 2;
        ctx.strokeRect(x0 - 1, 51, barW + 2, barH + 2);

        text("FUEL", edge, 76, MUTED, 10, right ? "right" : "left", "500");
        if (s.hyperCool === 0) {
          text("HYPERSPACE READY", edge, 90, INK, 10, right ? "right" : "left");
        } else {
          const pct = Math.round((1 - s.hyperCool / HYPER_COOL_TICKS) * 100);
          text(`HYPERSPACE ${pct}%`, edge, 90, FAINT, 10, right ? "right" : "left");
        }
      }

      const { net: n } = hudRef.current;
      text(clock(MATCH_TICKS - world.tick), FIELD_W / 2, 30, INK, 17, "center", "700");
      // Hot-seat has no wire; printing a connection would be printing a fiction.
      if (!hudRef.current.hotseat) {
        const rtt = n.rttMs === null ? "" : ` · ${Math.round(n.rttMs)} ms`;
        text(`${n.mode}${rtt}`, FIELD_W / 2, 48, MUTED, 11, "center", "500");
      }
    };

    const draw = () => {
      frame = requestAnimationFrame(draw);
      if (resizeRef.current) {
        resizeRef.current = false;
        applySize();
      }
      const world = worldRef.current;
      if (!world) return;
      const { scale, ox, oy } = viewRef.current;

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

      // The well, drawn as plain rings. No gradient — the map is a diagram.
      for (const r of GUIDE_RINGS) ring(r, FAINT, 1, []);

      // Spawn marks sit on the middle ring, where both seats open.
      ctx.strokeStyle = FAINT;
      ctx.lineWidth = 2;
      for (const s of SPAWNS) ctx.strokeRect(s.x - 3, s.y - 3, 6, 6);

      ctx.fillStyle = INK;
      for (const d of world.debris) ctx.fillRect(d.x - 1.5, d.y - 1.5, 3, 3);

      for (const t of world.torpedoes) {
        wrapped(t.x, t.y, TORPEDO_R + 3, (px, py) => {
          ctx.fillStyle = SEAT_COLOR[t.owner];
          ctx.fillRect(px - TORPEDO_R, py - TORPEDO_R, TORPEDO_R * 2, TORPEDO_R * 2);
          ctx.strokeStyle = INK;
          ctx.lineWidth = 1.5;
          ctx.strokeRect(px - TORPEDO_R - 0.75, py - TORPEDO_R - 0.75, TORPEDO_R * 2 + 1.5, TORPEDO_R * 2 + 1.5);
        });
      }

      for (let i = 0; i < 2; i++) {
        const idx: PlayerIndex = i === 0 ? 0 : 1;
        const s = world.ships[idx];
        if (s.respawn > 0) drawDown(s, idx);
        else drawShip(s, idx);
      }

      // The star, last of the field furniture so nothing draws over it. Yellow
      // is never a player, and here it's the one thing on the board that kills
      // both of them. The dashed ring is the exact line the engine tests.
      ring(STAR_HAZARD_R, INK, 2, [7, 6]);
      ctx.fillStyle = ACCENT;
      ctx.beginPath();
      ctx.arc(STAR_X, STAR_Y, STAR_R, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = INK;
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.arc(STAR_X, STAR_Y, STAR_R - 1.5, 0, Math.PI * 2);
      ctx.stroke();

      drawHud(world);

      const hud = hudRef.current;
      if (hud.result.over) {
        const winner: PlayerIndex | null = hud.result.winner;
        const w = 440;
        const h = 132;
        const x = (FIELD_W - w) / 2;
        const y = FIELD_H / 2 - h / 2;
        panel(x, y, w, h);
        const title =
          winner === null
            ? "MUTUAL LOSS"
            : winner === seat && !hud.hotseat
              ? "YOU WIN"
              : `${SEAT_NAME[winner]} WINS`;
        text(title, FIELD_W / 2, y + 58, winner === null ? INK : SEAT_COLOR[winner], 30, "center", "700");
        text(
          winner === null ? "Nobody walks out of the well." : "Three hulls down — match over.",
          FIELD_W / 2,
          y + 92,
          MUTED,
          13,
          "center",
          "500",
        );
      } else if (!hud.hotseat && !hud.presence[seat === 0 ? 1 : 0]) {
        // Nobody to wait for at one keyboard: both seats are here from frame one.
        const w = 380;
        const h = 70;
        const x = (FIELD_W - w) / 2;
        const y = FIELD_H / 2 + 70;
        panel(x, y, w, h);
        text("WAITING FOR OPPONENT", FIELD_W / 2, y + 34, INK, 16, "center", "700");
        text("Share the room link to start.", FIELD_W / 2, y + 55, MUTED, 12, "center", "500");
      }

      ctx.restore();

      // Field border, drawn in screen space so it stays crisp.
      ctx.strokeStyle = INK;
      ctx.lineWidth = 2;
      ctx.strokeRect(ox + 1, oy + 1, FIELD_W * scale - 2, FIELD_H * scale - 2);

      // A fresh object per publish: the match hook keeps the reference and reads
      // it a tick later, so handing it our mutable held state would leak edits.
      const snap = (h: Held): SpacewarInput => ({
        left: h.left,
        right: h.right,
        thrust: h.thrust,
        fire: h.fire,
        hyper: h.hyper,
      });
      const [red, blue] = heldRef.current;
      if (hotseat) {
        setInput(snap(red), 0);
        setInput(snap(blue), 1);
      } else {
        setInput(snap(red));
      }
    };

    frame = requestAnimationFrame(draw);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
    };
  }, [worldRef, seat, setInput, hotseat]);

  /* -------------------------------- chrome ------------------------------- */

  // Hot-seat always has both ships crewed, so there is nothing to wait for.
  const opponentHere = hotseat || presence[seat === 0 ? 1 : 0];
  const status = result.over
    ? result.winner === null
      ? "Both ships lost — the star takes the round."
      : hotseat
        ? `${SEAT_NAME[result.winner]} takes the field.`
        : result.winner === seat
          ? "The field is yours."
          : "You're out of hulls."
    : opponentHere
      ? "Three hulls each. Let the star do the aiming."
      : "Waiting for your opponent…";
  const tone = result.over ? "good" : opponentHere ? "active" : "idle";

  return (
    <div className="flex w-full flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
        <Eyebrow>Orbit</Eyebrow>
        {hotseat ? (
          // Two schemes, each in its seat's colour — the only cue for which half
          // of the keyboard is yours.
          <span className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-[var(--muted)]">
            <span>
              <b className="text-[var(--p0)]">RED</b> A/D turn · W thrust · space fires · Q
              hyperspace
            </span>
            <span>
              <b className="text-[var(--p1)]">BLUE</b> ←/→ turn · ↑ thrust · ⇧ or / fires · .
              hyperspace
            </span>
          </span>
        ) : (
          <span className="text-xs text-[var(--muted)]">
            ←/→ turn · ↑ thrust · space fires · H hyperspace
          </span>
        )}
      </div>

      <Panel inset className="p-2">
        <div ref={wrapRef} className="relative aspect-[45/31] max-h-[70vh] w-full">
          <canvas
            ref={canvasRef}
            aria-label={
              hotseat
                ? "Orbit, two players at one keyboard. Red turns with A and D, thrusts with W, fires with space and jumps with Q. Blue turns with the left and right arrows, thrusts with up, fires with right shift and jumps with the period key."
                : `Orbit. You are seat ${seat + 1}, ${
                    seat === 0
                      ? "red, starting left of the star"
                      : "blue, starting right of the star"
                  }. Turn with the left and right arrows, thrust with up, fire with space.`
            }
            role="img"
            className="block h-full w-full select-none touch-none"
          />
        </div>
      </Panel>

      <StatusLine tone={tone}>{status}</StatusLine>
    </div>
  );
}
