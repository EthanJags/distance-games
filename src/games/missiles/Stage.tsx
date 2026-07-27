"use client";

import { useEffect, useRef } from "react";
import { Eyebrow, Panel, StatusLine } from "@/components/ui";
import type { Seat, StageProps } from "@/games/types";
import {
  AMMO_MAX,
  ATTACK_COST,
  BLAST_R_INTERCEPT,
  CITY_H,
  CITY_W,
  FIELD_H,
  FIELD_W,
  GROUND_Y,
  INTERCEPT_COST,
  MATCH_TICKS,
  SILO_H,
  SILO_W,
  SILO_X,
  SILO_Y,
  standing,
  type MissilesInput,
  type MissilesWorld,
} from "./engine";

/**
 * The board. Everything inside the frame is drawn by hand at 60fps from
 * `worldRef.current`; React only owns the chrome around the canvas.
 *
 * The crosshair is the whole interface, so the pointer has to land exactly
 * where the sim thinks it did — `screenToField` is the inverse of the letterbox
 * transform the draw loop sets up, and both read the same `viewRef`.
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

const SEAT_COLOR = [P0, P1] as const;
const SEAT_NAME = ["RED", "BLUE"] as const;

/** Keyboard fallback: field units per second. */
const KEY_SPEED = 460;
/** Retina is worth paying for; a 3x phone buffer is not. */
const MAX_DPR = 2;

type Held = { attack: boolean; intercept: boolean };
type Keys = { up: boolean; down: boolean; left: boolean; right: boolean };
type Aim = { x: number; y: number };
type View = { scale: number; ox: number; oy: number };

const SEATS = [0, 1] as const;

function blankHeld(): Held {
  return { attack: false, intercept: false };
}

function blankKeys(): Keys {
  return { up: false, down: false, left: false, right: false };
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function clock(ticks: number): string {
  const total = Math.max(0, Math.ceil(ticks / 60));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
}

/** A centred block of text on a card, square-cornered and ruled. */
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

export default function MissilesStage({
  worldRef,
  seat,
  setInput,
  hotseat,
  net,
  players,
  presence,
  result,
}: StageProps<MissilesWorld, MissilesInput>) {
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  /**
   * One crosshair per seat, in field units, each seeded from the world once.
   *
   * Online only this browser's slot is ever touched — the mouse serves the one
   * seat sitting here. A mouse cannot be in two places, so hot-seat leaves the
   * pointer out of it entirely and slides both crosshairs from the keyboard.
   */
  const aimsRef = useRef<[Aim, Aim]>([
    { x: FIELD_W / 2, y: GROUND_Y - 110 },
    { x: FIELD_W / 2, y: GROUND_Y - 110 },
  ]);
  const seededRef = useRef<[boolean, boolean]>([false, false]);
  const heldRef = useRef<[Held, Held]>([blankHeld(), blankHeld()]);
  /**
   * A click that opens and closes between two frames would otherwise never be
   * published. The latch holds the press for exactly one frame, which is also
   * the clean edge the engine launches on.
   */
  const latchRef = useRef<[Held, Held]>([blankHeld(), blankHeld()]);
  const keysRef = useRef<[Keys, Keys]>([blankKeys(), blankKeys()]);
  const viewRef = useRef<View>({ scale: 1, ox: 0, oy: 0 });

  /** Chrome the draw loop needs but that changes at React's pace, not 60fps. */
  const hudRef = useRef({ seat, net, players, presence, result, hotseat });
  useEffect(() => {
    hudRef.current = { seat, net, players, presence, result, hotseat };
  }, [seat, net, players, presence, result, hotseat]);

  /* ------------------------------- input -------------------------------- */

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    // Online this browser speaks for one seat, so its slot is the only one the
    // pointer and the merged key set ever write.
    const held = heldRef.current[seat];
    const latch = latchRef.current[seat];
    const keysMine = keysRef.current[seat];

    /** Screen pixels back into field units — the inverse of the draw transform. */
    const screenToField = (clientX: number, clientY: number) => {
      const rect = canvas.getBoundingClientRect();
      const { scale, ox, oy } = viewRef.current;
      aimsRef.current[seat] = {
        x: clamp((clientX - rect.left - ox) / scale, 6, FIELD_W - 6),
        y: clamp((clientY - rect.top - oy) / scale, 6, GROUND_Y),
      };
      seededRef.current[seat] = true;
    };

    const onMove = (e: PointerEvent) => screenToField(e.clientX, e.clientY);

    const onDown = (e: PointerEvent) => {
      // Aim first: a click with no prior move still lands where it was clicked.
      screenToField(e.clientX, e.clientY);
      if (e.button === 0) {
        held.intercept = true;
        latch.intercept = true;
      } else if (e.button === 2) {
        held.attack = true;
        latch.attack = true;
      } else {
        return;
      }
      e.preventDefault();
    };

    const onUp = (e: PointerEvent) => {
      if (e.button === 0) held.intercept = false;
      else if (e.button === 2) held.attack = false;
    };

    // Right-click is the attack button, so the browser's menu must not open.
    const onContextMenu = (e: MouseEvent) => e.preventDefault();

    const onBlur = () => {
      for (const s of SEATS) {
        Object.assign(heldRef.current[s], blankHeld());
        Object.assign(keysRef.current[s], blankKeys());
      }
    };

    const isTyping = (target: EventTarget | null) =>
      target instanceof HTMLElement &&
      (target.isContentEditable ||
        target.tagName === "INPUT" ||
        target.tagName === "TEXTAREA" ||
        target.tagName === "SELECT");

    /** Online: one crosshair, so both key clusters push it. */
    const onKey = (e: KeyboardEvent, down: boolean) => {
      if (isTyping(e.target)) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const keys = keysMine;
      switch (e.key) {
        case "ArrowUp":
        case "w":
          keys.up = down;
          break;
        case "ArrowDown":
        case "s":
          keys.down = down;
          break;
        case "ArrowLeft":
        case "a":
          keys.left = down;
          break;
        case "ArrowRight":
        case "d":
          keys.right = down;
          break;
        case " ":
          if (down && !e.repeat) latch.intercept = true;
          held.intercept = down;
          break;
        case "f":
          if (down && !e.repeat) latch.attack = true;
          held.attack = down;
          break;
        default:
          return;
      }
      // Only once we know it's a crosshair key, so the page still scrolls otherwise.
      e.preventDefault();
    };

    /**
     * Hot-seat: WASD slides red's crosshair, the arrows slide blue's, and each
     * seat carries its own pair of triggers.
     *
     * Keyed on `code`, not `key`, because blue fires with Right Shift — while
     * it is held every one of red's letters arrives capitalised, and a `key`
     * switch would drop red's movement for the length of the salvo.
     */
    const onSplitKey = (e: KeyboardEvent, down: boolean) => {
      if (isTyping(e.target)) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const [red, blue] = keysRef.current;
      const trigger = (s: Seat, weapon: keyof Held) => {
        if (down && !e.repeat) latchRef.current[s][weapon] = true;
        heldRef.current[s][weapon] = down;
      };
      switch (e.code) {
        case "KeyW":
          red.up = down;
          break;
        case "KeyS":
          red.down = down;
          break;
        case "KeyA":
          red.left = down;
          break;
        case "KeyD":
          red.right = down;
          break;
        case "Space":
          trigger(0, "attack");
          break;
        case "KeyQ":
        case "KeyE":
          trigger(0, "intercept");
          break;
        case "ArrowUp":
          blue.up = down;
          break;
        case "ArrowDown":
          blue.down = down;
          break;
        case "ArrowLeft":
          blue.left = down;
          break;
        case "ArrowRight":
          blue.right = down;
          break;
        case "ShiftRight":
        case "Slash":
          trigger(1, "attack");
          break;
        case "Period":
        case "Comma":
          trigger(1, "intercept");
          break;
        default:
          return;
      }
      e.preventDefault();
    };

    const onKeyDown = (e: KeyboardEvent) => (hotseat ? onSplitKey(e, true) : onKey(e, true));
    const onKeyUp = (e: KeyboardEvent) => (hotseat ? onSplitKey(e, false) : onKey(e, false));

    // The pointer can only ever aim one seat, so hot-seat leaves it unbound —
    // and with nothing on right-click, the browser's menu may as well work.
    if (!hotseat) {
      canvas.addEventListener("pointermove", onMove);
      canvas.addEventListener("pointerdown", onDown);
      canvas.addEventListener("contextmenu", onContextMenu);
      window.addEventListener("pointerup", onUp);
    }
    window.addEventListener("keydown", onKeyDown, { passive: false });
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", onBlur);

    return () => {
      if (!hotseat) {
        canvas.removeEventListener("pointermove", onMove);
        canvas.removeEventListener("pointerdown", onDown);
        canvas.removeEventListener("contextmenu", onContextMenu);
        window.removeEventListener("pointerup", onUp);
      }
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", onBlur);
    };
  }, [seat, hotseat]);

  /* ------------------------------ draw loop ------------------------------ */

  useEffect(() => {
    const canvas = canvasRef.current;
    const wrap = wrapRef.current;
    if (!canvas || !wrap) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    let frame = 0;
    let dpr = 0;
    let cssW = Math.max(1, wrap.clientWidth);
    let cssH = Math.max(1, wrap.clientHeight);
    let dirty = true;
    let last = 0;

    const observer = new ResizeObserver((entries) => {
      const box = entries[0]?.contentRect;
      if (!box) return;
      cssW = Math.max(1, box.width);
      cssH = Math.max(1, box.height);
      dirty = true;
    });
    observer.observe(wrap);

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

    const drawHud = (world: MissilesWorld) => {
      const hud = hudRef.current;
      const me = hud.seat;

      for (const s of [0, 1] as const) {
        const right = s === 1;
        const edge = right ? FIELD_W - 28 : 28;
        const color = SEAT_COLOR[s];
        const meta = hud.players[s];
        const who = meta ? meta.name.slice(0, 12) : "open seat";
        const left = standing(world.cities[s]);

        text(
          `${SEAT_NAME[s]} · ${who}${s === me && !hud.hotseat ? " (you)" : ""} · ${left} ${left === 1 ? "CITY" : "CITIES"}`.toUpperCase(),
          edge,
          26,
          INK,
          11,
          right ? "right" : "left"
        );

        // Magazine. One block per shell, so cost reads off the bar directly.
        const bw = 14;
        const gap = 3;
        const ammo = world.batteries[s].ammo;
        for (let i = 0; i < AMMO_MAX; i++) {
          const bx = right ? edge - bw - i * (bw + gap) : edge + i * (bw + gap);
          if (i < ammo) {
            ctx.fillStyle = color;
            ctx.fillRect(bx, 34, bw, 12);
          } else {
            ctx.strokeStyle = FAINT;
            ctx.lineWidth = 2;
            ctx.strokeRect(bx + 1, 35, bw - 2, 10);
          }
        }
      }

      text(clock(world.timeLeft), FIELD_W / 2, 30, INK, 22, "center", "700", MONO);
      // No wire in hot-seat, so there is no connection to report honestly.
      if (!hud.hotseat) {
        const rtt = hud.net.rttMs === null ? "" : ` · ${Math.round(hud.net.rttMs)} ms`;
        text(`${hud.net.mode}${rtt}`, FIELD_W / 2, 46, MUTED, 11, "center", "500", MONO);
      }
    };

    const draw = (now: number) => {
      frame = requestAnimationFrame(draw);

      const elapsed = last === 0 ? 0 : Math.min((now - last) / 1000, 0.1);
      last = now;

      // --- input: held keys slide each crosshair at a fixed rate -------------
      // Both slots run through the same loop; online the seat that isn't here
      // never has a key down, so its pass costs nothing.
      for (const s of SEATS) {
        const keys = keysRef.current[s];
        const kx = (keys.right ? 1 : 0) - (keys.left ? 1 : 0);
        const ky = (keys.down ? 1 : 0) - (keys.up ? 1 : 0);
        if (kx === 0 && ky === 0) continue;
        const aimed = aimsRef.current[s];
        aimsRef.current[s] = {
          x: clamp(aimed.x + kx * KEY_SPEED * elapsed, 6, FIELD_W - 6),
          y: clamp(aimed.y + ky * KEY_SPEED * elapsed, 6, GROUND_Y),
        };
        seededRef.current[s] = true;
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
      if (!world) return;
      const hud = hudRef.current;
      const me = hud.seat;
      const them: Seat = me === 0 ? 1 : 0;

      // Open each crosshair over its own row rather than at an arbitrary point.
      for (const s of hud.hotseat ? SEATS : [me]) {
        if (seededRef.current[s]) continue;
        seededRef.current[s] = true;
        aimsRef.current[s] = { x: world.batteries[s].aimX, y: world.batteries[s].aimY };
      }

      const scale = Math.min(cssW / FIELD_W, cssH / FIELD_H);
      const ox = (cssW - FIELD_W * scale) / 2;
      const oy = (cssH - FIELD_H * scale) / 2;
      viewRef.current = { scale, ox, oy };

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.fillStyle = CARD;
      ctx.fillRect(0, 0, cssW, cssH);
      ctx.save();
      ctx.translate(ox, oy);
      ctx.scale(scale, scale);
      ctx.beginPath();
      ctx.rect(0, 0, FIELD_W, FIELD_H);
      ctx.clip();

      // --- sky and ground ---------------------------------------------------
      ctx.fillStyle = PAPER;
      ctx.fillRect(0, 0, FIELD_W, FIELD_H);

      ctx.strokeStyle = FAINT;
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (let y = 140; y < GROUND_Y; y += 88) {
        ctx.moveTo(0, y + 0.5);
        ctx.lineTo(FIELD_W, y + 0.5);
      }
      ctx.stroke();

      ctx.strokeStyle = INK;
      ctx.lineWidth = 3;
      ctx.setLineDash([14, 14]);
      ctx.beginPath();
      ctx.moveTo(FIELD_W / 2, 60);
      ctx.lineTo(FIELD_W / 2, GROUND_Y);
      ctx.stroke();
      ctx.setLineDash([]);

      ctx.fillStyle = INK;
      ctx.fillRect(0, GROUND_Y, FIELD_W, FIELD_H - GROUND_Y);

      // --- silos and cities -------------------------------------------------
      for (const s of [0, 1] as const) {
        const color = SEAT_COLOR[s];
        const sx = SILO_X[s];

        ctx.fillStyle = INK;
        ctx.fillRect(sx - SILO_W / 2, SILO_Y, SILO_W, SILO_H);
        // A seat-coloured mouth on a black structure: whose battery, not what it is.
        ctx.fillStyle = color;
        ctx.fillRect(sx - 7, SILO_Y - 6, 14, 12);
        // Both batteries are yours in hot-seat, so "which is mine" says nothing.
        if (s === me && !hud.hotseat) {
          ctx.strokeStyle = ACCENT;
          ctx.lineWidth = 3;
          ctx.strokeRect(sx - SILO_W / 2 - 5, SILO_Y - 11, SILO_W + 10, SILO_H + 16);
        }

        for (const city of world.cities[s]) {
          const cx = city.x - CITY_W / 2;
          const cy = GROUND_Y - CITY_H;
          if (city.alive) {
            ctx.fillStyle = color;
            ctx.fillRect(cx, cy, CITY_W, CITY_H);
            ctx.strokeStyle = INK;
            ctx.lineWidth = 3;
            ctx.strokeRect(cx + 1.5, cy + 1.5, CITY_W - 3, CITY_H - 3);
            ctx.fillStyle = INK;
            ctx.fillRect(cx + 8, cy + 7, 6, 6);
            ctx.fillRect(cx + CITY_W - 14, cy + 7, 6, 6);
          } else {
            // Rubble: black, low, and unmistakably not a city any more.
            ctx.fillStyle = INK;
            ctx.fillRect(cx + 2, GROUND_Y - 9, 12, 9);
            ctx.fillRect(cx + 18, GROUND_Y - 14, 9, 14);
            ctx.fillRect(cx + 31, GROUND_Y - 7, 11, 7);
          }
        }
      }

      // --- missiles ---------------------------------------------------------
      for (const m of world.missiles) {
        const color = SEAT_COLOR[m.owner];
        const attack = m.kind === "attack";

        ctx.strokeStyle = color;
        ctx.lineWidth = attack ? 3 : 2;
        if (!attack) ctx.setLineDash([7, 5]);
        ctx.beginPath();
        ctx.moveTo(m.sx, m.sy);
        ctx.lineTo(m.x, m.y);
        ctx.stroke();
        ctx.setLineDash([]);

        const half = attack ? 5 : 3.5;
        ctx.fillStyle = color;
        ctx.fillRect(m.x - half, m.y - half, half * 2, half * 2);
        if (attack) {
          ctx.strokeStyle = INK;
          ctx.lineWidth = 2;
          ctx.strokeRect(m.x - half - 1, m.y - half - 1, half * 2 + 2, half * 2 + 2);
        }

        // Where your own shot is headed. The opponent's designation stays
        // theirs — unless both shots are yours, as they are in hot-seat.
        if (m.owner === me || hud.hotseat) {
          ctx.strokeStyle = ACCENT;
          ctx.lineWidth = 2;
          ctx.strokeRect(m.tx - 4, m.ty - 4, 8, 8);
        }
      }

      // --- detonations. Flat discs, never glows. -----------------------------
      for (const b of world.blasts) {
        if (b.r <= 0.5) continue;
        ctx.fillStyle = ACCENT;
        ctx.beginPath();
        ctx.arc(b.x, b.y, b.r, 0, Math.PI * 2);
        ctx.fill();
        // A thicker black ring marks the warheads — the ones that take cities.
        ctx.strokeStyle = INK;
        ctx.lineWidth = b.razes ? 4 : 2;
        ctx.stroke();
      }

      // --- crosshairs -------------------------------------------------------
      // Online there is one, in the affordance colour: it is yours, and nothing
      // else on the field is yellow. Hot-seat draws two, and they can only be
      // told apart by seat colour, so that outranks the palette rule here.
      for (const s of hud.hotseat ? SEATS : [me]) {
        const aimed = aimsRef.current[s];
        const live = world.batteries[s].ammo >= INTERCEPT_COST;
        const hair = !live ? MUTED : hud.hotseat ? SEAT_COLOR[s] : ACCENT;

        ctx.strokeStyle = hair;
        ctx.lineWidth = 2;
        ctx.setLineDash([6, 6]);
        ctx.beginPath();
        ctx.arc(aimed.x, aimed.y, BLAST_R_INTERCEPT, 0, Math.PI * 2);
        ctx.stroke();
        ctx.setLineDash([]);

        ctx.strokeStyle = hair;
        ctx.lineWidth = 3;
        ctx.beginPath();
        for (const [dx, dy] of [
          [-1, 0],
          [1, 0],
          [0, -1],
          [0, 1],
        ] as const) {
          ctx.moveTo(aimed.x + dx * 8, aimed.y + dy * 8);
          ctx.lineTo(aimed.x + dx * 22, aimed.y + dy * 22);
        }
        ctx.stroke();
        ctx.fillStyle = INK;
        ctx.fillRect(aimed.x - 2, aimed.y - 2, 4, 4);
      }

      drawHud(world);

      // --- overlays ---------------------------------------------------------
      // Hot-seat has both seats filled from the first frame; there is no wait.
      if (!hud.hotseat && (!hud.presence[0] || !hud.presence[1])) {
        plaque(ctx, "waiting for opponent", "the barrage opens when both seats are filled");
      } else {
        const mine = standing(world.cities[me]);
        const theirs = standing(world.cities[them]);
        const winner: Seat | null = world.over
          ? world.winner
          : hud.result.over
            ? hud.result.winner
            : null;
        if (world.over || hud.result.over) {
          const title =
            winner === null
              ? "a draw"
              : hud.hotseat
                ? `${SEAT_NAME[winner].toLowerCase()} wins`
                : winner === me
                  ? "you win"
                  : "you lose";
          // Hot-seat has no "you", so the scoreline reads red-then-blue.
          const score = hud.hotseat
            ? `${standing(world.cities[0])} – ${standing(world.cities[1])}`
            : `${mine} – ${theirs}`;
          plaque(ctx, title, `${score} cities`);
        }
      }

      ctx.restore();

      // Field border, drawn in screen space so it stays crisp.
      ctx.strokeStyle = INK;
      ctx.lineWidth = 4;
      ctx.strokeRect(ox + 2, oy + 2, FIELD_W * scale - 4, FIELD_H * scale - 4);

      // --- publish ----------------------------------------------------------
      const publish = (s: Seat, withSeat: boolean) => {
        const held = heldRef.current[s];
        const latch = latchRef.current[s];
        const aimed = aimsRef.current[s];
        const input: MissilesInput = {
          aimX: aimed.x,
          aimY: aimed.y,
          attack: held.attack || latch.attack,
          intercept: held.intercept || latch.intercept,
        };
        // Online the seat stays unsaid: a browser only ever speaks for itself.
        if (withSeat) setInput(input, s);
        else setInput(input);
        latch.attack = false;
        latch.intercept = false;
      };

      if (hud.hotseat) for (const s of SEATS) publish(s, true);
      else publish(me, false);
    };

    frame = requestAnimationFrame(draw);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
    };
  }, [setInput, worldRef]);

  /* -------------------------------- chrome ------------------------------- */

  // Both seats are at this keyboard, so hot-seat never waits for anyone.
  const opponentPresent = hotseat || (presence[0] && presence[1]);
  const status = !opponentPresent
    ? "Waiting for the other seat"
    : result.over
      ? result.winner === null
        ? "A draw — both rows still standing"
        : hotseat
          ? `${SEAT_NAME[result.winner]} is the last row standing`
          : result.winner === seat
            ? "Their last city is gone"
            : "Your last city is gone"
      : "One magazine, two weapons. Spend it well.";

  return (
    <div className="mx-auto w-full max-w-[60rem]">
      <Panel className="block-shadow p-2 sm:p-3">
        <div
          ref={wrapRef}
          className="frame-sunken relative w-full"
          style={{ aspectRatio: `${FIELD_W} / ${FIELD_H}`, backgroundColor: FAINT }}
        >
          <canvas
            ref={canvasRef}
            aria-label={
              hotseat
                ? "Salvo, two players at one keyboard. Red on the left aims with W A S D, attacks with space and intercepts with Q. Blue on the right aims with the arrow keys, attacks with right shift and intercepts with the period key."
                : `Salvo. You are seat ${seat + 1}, ${
                    seat === 0 ? "red on the left" : "blue on the right"
                  }. Move the crosshair with the mouse or the arrow keys, space to intercept, F to attack.`
            }
            role="img"
            className="block h-full w-full select-none"
            // The pointer is the crosshair online, so it hides. Hot-seat aims
            // from the keyboard and has no reason to swallow the cursor.
            style={{ touchAction: "none", cursor: hotseat ? "default" : "none" }}
          />
        </div>
      </Panel>

      <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
        {hotseat ? (
          <>
            {/* Each half of the keyboard, in the colour of the row it fires. */}
            <Eyebrow className="text-[var(--p0)]">
              Red · WASD aims · space attacks ({ATTACK_COST}) · Q intercepts ({INTERCEPT_COST})
            </Eyebrow>
            <Eyebrow className="text-[var(--p1)]">
              Blue · arrows aim · ⇧ or / attacks ({ATTACK_COST}) · . intercepts ({INTERCEPT_COST})
            </Eyebrow>
            <Eyebrow>{MATCH_TICKS / 60}s on the clock</Eyebrow>
          </>
        ) : (
          <>
            <Eyebrow>
              Click or space to intercept ({INTERCEPT_COST}) · right-click or F to attack (
              {ATTACK_COST})
            </Eyebrow>
            <Eyebrow>
              Arrows move the crosshair · {MATCH_TICKS / 60}s on the clock
            </Eyebrow>
          </>
        )}
      </div>

      <div className="mt-2">
        <StatusLine tone={result.over ? "good" : opponentPresent ? "idle" : "active"}>
          {status}
        </StatusLine>
      </div>
    </div>
  );
}
