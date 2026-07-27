"use client";

import { useEffect, useRef } from "react";
import { Eyebrow, Panel, StatusLine } from "@/components/ui";
import { seatColor, type PlayerIndex, type Seat, type StageProps } from "@/games/types";
import {
  FIELD_H,
  FIELD_W,
  MATCH_TICKS,
  MAX_LIVES,
  RELOAD_TICKS,
  SHELL_R,
  spawnsFor,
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

/**
 * Seat 0 is red and seat 1 is blue everywhere on the site. Seats 2 and 3 spend
 * the rest of the palette — yellow and black — and both of those already have a
 * job in this game, so both are paid for below.
 *
 * Black is the wall colour, so a black tank on a black block would vanish. Every
 * seat mark is drawn with an outline, and seat 3's outline inverts to white: the
 * hull, the barrel and its shells all carry a white edge, which reads on paper
 * and on structure alike. Nothing else in the arena is outlined in white.
 */
const SEAT_COLOR = [P0, P1, ACCENT, INK] as const;
const SEAT_NAME = ["RED", "BLUE", "YELLOW", "BLACK"] as const;
const SEAT_EDGE = [INK, INK, INK, CARD] as const;

const MONO = "ui-monospace, SFMono-Regular, Menlo, monospace";
const SANS = 'system-ui, -apple-system, "Segoe UI", sans-serif';

/** Retina is worth paying for; a 3x phone buffer is not. */
const MAX_DPR = 2;
/** Keyboard turret traverse, rad/sec. Roughly the engine's own slew rate. */
const KEY_AIM_SPEED = 2.6;

/**
 * Hot-seat control sets. One row per seat, in seat order, bound by `event.code`
 * so the physical key is what matters — see the note in the keyboard effect.
 */
const SCHEMES: readonly {
  fwd: string;
  back: string;
  left: string;
  right: string;
  aimCcw: string;
  aimCw: string;
  fire: readonly string[];
  hint: string;
}[] = [
  {
    fwd: "KeyW",
    back: "KeyS",
    left: "KeyA",
    right: "KeyD",
    aimCcw: "KeyQ",
    aimCw: "KeyE",
    fire: ["Space"],
    hint: "W/S drive · A/D hull · Q/E turret · space fires",
  },
  {
    fwd: "ArrowUp",
    back: "ArrowDown",
    left: "ArrowLeft",
    right: "ArrowRight",
    aimCcw: "Comma",
    aimCw: "Period",
    fire: ["ShiftRight", "Slash"],
    hint: "↑/↓ drive · ←/→ hull · ,/. turret · right shift (or /) fires",
  },
  {
    fwd: "KeyI",
    back: "KeyK",
    left: "KeyJ",
    right: "KeyL",
    aimCcw: "KeyU",
    aimCw: "KeyO",
    fire: ["KeyP"],
    hint: "I/K drive · J/L hull · U/O turret · P fires",
  },
  {
    fwd: "KeyT",
    back: "KeyG",
    left: "KeyF",
    right: "KeyH",
    aimCcw: "KeyR",
    aimCw: "KeyY",
    fire: ["KeyV"],
    hint: "T/G drive · F/H hull · R/Y turret · V fires",
  },
];

const MAX_SEATS = SCHEMES.length;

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

const noHeld = (): Held => ({
  fwd: false,
  back: false,
  left: false,
  right: false,
  aimCcw: false,
  aimCw: false,
  fireKey: false,
  firePointer: false,
});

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
  hotseat = false,
  net,
  players,
  presence,
  playerCount,
  result,
}: StageProps<TanksWorld, TanksInput>) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  /** How many crews are in it. Two is the duel; three and four are a free-for-all. */
  const seats = Math.max(2, Math.min(playerCount || 2, MAX_SEATS));

  /**
   * Control sets, not seats. Online only set 0 is ever written — every scheme
   * plus the mouse feeds the one player sitting here. In hot-seat they split,
   * one set per seat, and each set owns its own half of the keyboard.
   */
  const heldRef = useRef<Held[]>([noHeld(), noHeld(), noHeld(), noHeld()]);
  const pointerRef = useRef<Pointer>(null);
  /**
   * Which device last laid each gun. The pointer wins the moment it moves, and
   * the turret keys take it back — so a mouse player never fights a stale
   * keyboard bearing and a trackpad-less player is never stuck. Only set 0 ever
   * sees the pointer: one mouse cannot serve four turrets.
   */
  const aimModeRef = useRef<("none" | "pointer" | "keys")[]>(["none", "none", "none", "none"]);
  /** Each keyboard's own bearing, integrated here rather than in the engine. */
  const keyAimRef = useRef<number[]>([0, 0, 0, 0]);

  /** Chrome the draw loop needs but that changes at React's pace, not 60fps. */
  const hudRef = useRef({ seat, net, players, presence, result });
  useEffect(() => {
    hudRef.current = { seat, net, players, presence, result };
  }, [seat, net, players, presence, result]);

  // In hot-seat every seat is here from the first frame; there is nobody to
  // wait for.
  const everyoneHere = hotseat || presence.slice(0, seats).every((there, i) => i === seat || there);

  /* ------------------------------- keyboard ------------------------------- */

  useEffect(() => {
    const held = heldRef.current;

    const isTyping = (target: EventTarget | null) =>
      target instanceof HTMLElement &&
      (target.isContentEditable ||
        target.tagName === "INPUT" ||
        target.tagName === "TEXTAREA" ||
        target.tagName === "SELECT");

    /**
     * Physical key → the control sets it feeds. Bound by `event.code` because
     * that is the key's place on the keyboard, not the letter printed on it: on
     * an AZERTY board `event.key` for the W position is "z", and four players
     * sharing one keyboard need the *positions* to stay where they are.
     */
    const bound = new Map<string, [number, keyof Held][]>();
    const add = (code: string, set: number, field: keyof Held) => {
      const list = bound.get(code);
      if (list) list.push([set, field]);
      else bound.set(code, [[set, field]]);
    };
    const bindScheme = (scheme: (typeof SCHEMES)[number], set: number, driveOnly = false) => {
      add(scheme.fwd, set, "fwd");
      add(scheme.back, set, "back");
      add(scheme.left, set, "left");
      add(scheme.right, set, "right");
      if (driveOnly) return;
      add(scheme.aimCcw, set, "aimCcw");
      add(scheme.aimCw, set, "aimCw");
      for (const code of scheme.fire) add(code, set, "fireKey");
    };

    if (hotseat) {
      // One keyboard, one scheme per seat.
      for (let i = 0; i < seats; i++) bindScheme(SCHEMES[i], i);
    } else {
      bindScheme(SCHEMES[0], 0);
      // Online the arrows are a second name for WASD. The rest of seat 1's
      // scheme stays unbound: they would be new keys on one that already works.
      bindScheme(SCHEMES[1], 0, true);
    }

    const set = (event: KeyboardEvent, down: boolean) => {
      if (isTyping(event.target)) return;
      // Right shift is blue's trigger, so it can't be treated as a modifier —
      // but it never sets `shiftKey` on its own keydown anyway.
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      const targets = bound.get(event.code);
      if (!targets) return;
      for (const [i, field] of targets) {
        held[i][field] = down;
        // Taking the turret keys takes the gun back off the mouse.
        if (down && (field === "aimCcw" || field === "aimCw")) aimModeRef.current[i] = "keys";
      }
      // Only once we know it's a game key, so the page still scrolls otherwise.
      event.preventDefault();
    };

    const onDown = (event: KeyboardEvent) => {
      // A held key repeats; the state is already set, but the page must still
      // not scroll underneath it.
      if (event.repeat) {
        if (bound.has(event.code)) event.preventDefault();
        return;
      }
      set(event, true);
    };
    const onUp = (event: KeyboardEvent) => set(event, false);

    // Releasing everything on blur stops a held throttle sticking when the
    // window loses focus mid-drive.
    const onBlur = () => {
      for (const h of held) {
        h.fwd = false;
        h.back = false;
        h.left = false;
        h.right = false;
        h.aimCcw = false;
        h.aimCw = false;
        h.fireKey = false;
        h.firePointer = false;
      }
    };

    window.addEventListener("keydown", onDown, { passive: false });
    window.addEventListener("keyup", onUp);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("keydown", onDown);
      window.removeEventListener("keyup", onUp);
      window.removeEventListener("blur", onBlur);
    };
  }, [hotseat, seats]);

  /* -------------------------------- pointer ------------------------------- */

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    // One mouse cannot lay two guns, and a cursor that silently drove red's
    // turret would fight red's own Q/E. Hot-seat is keyboard-only.
    if (hotseat) return;
    const held = heldRef.current[0];

    const track = (event: PointerEvent) => {
      const rect = canvas.getBoundingClientRect();
      pointerRef.current = { x: event.clientX - rect.left, y: event.clientY - rect.top };
      aimModeRef.current[0] = "pointer";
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
  }, [hotseat]);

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

    /**
     * Yellow is the affordance colour in a duel and seat 2's colour once a third
     * crew sits down, so from three players up the arena stops spending it on
     * anything that isn't that seat: your own ring goes white, and the marks
     * that were yellow take the colour of the seat they belong to.
     */
    const duel = seats === 2;
    const loadedTint = (idx: number) => (duel ? ACCENT : SEAT_COLOR[idx]);
    /** What your own gun's marks are painted in: the duel's yellow, or your seat. */
    const ownTint = (idx: number) => (duel && !hotseat ? ACCENT : SEAT_COLOR[idx]);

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
      const edge = SEAT_EDGE[idx];
      // Spawn protection blinks rather than tinting, so the seat colour never lies.
      const ghost = t.invuln > 0 && tick % 12 < 6;

      ctx.save();
      ctx.translate(t.x, t.y);
      ctx.rotate(t.hull);
      // Tracks are structure-black on every hull — except black's, which would
      // then be one solid silhouette against a block.
      ctx.fillStyle = edge === INK ? INK : MUTED;
      ctx.fillRect(-15, -14, 30, 5);
      ctx.fillRect(-15, 9, 30, 5);
      if (ghost) {
        ctx.strokeStyle = color;
        ctx.lineWidth = 3;
        ctx.strokeRect(-12.5, -8.5, 25, 17);
      } else {
        ctx.fillStyle = color;
        ctx.fillRect(-14, -10, 28, 20);
        ctx.strokeStyle = edge;
        ctx.lineWidth = 2.5;
        ctx.strokeRect(-12.75, -8.75, 25.5, 17.5);
      }
      ctx.restore();

      ctx.save();
      ctx.translate(t.x, t.y);
      ctx.rotate(t.turret);
      ctx.lineCap = "butt";
      // The barrel is a black bar, so black's gets a white casing under it.
      if (edge !== INK) {
        ctx.strokeStyle = edge;
        ctx.lineWidth = 9;
        ctx.beginPath();
        ctx.moveTo(0, 0);
        ctx.lineTo(26, 0);
        ctx.stroke();
      }
      ctx.strokeStyle = INK;
      ctx.lineWidth = 5;
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.lineTo(26, 0);
      ctx.stroke();
      if (!ghost) {
        ctx.fillStyle = color;
        ctx.fillRect(-8, -8, 16, 16);
        ctx.strokeStyle = edge;
        ctx.lineWidth = 2.5;
        ctx.strokeRect(-6.75, -6.75, 13.5, 13.5);
      }
      ctx.restore();

      if (mine) {
        // Your own hull wears a ring so you never hunt for it. In a duel that
        // ring is the affordance colour; with three or four crews yellow is a
        // seat, so it becomes a black dashed ring on a white one — no seat owns
        // either, and the pair reads on paper and on a wall alike.
        const x = t.x - TANK_R - 6;
        const y = t.y - TANK_R - 6;
        const side = (TANK_R + 6) * 2;
        if (duel) {
          ctx.strokeStyle = ACCENT;
          ctx.lineWidth = 2.5;
          ctx.strokeRect(x, y, side, side);
        } else {
          ctx.strokeStyle = CARD;
          ctx.lineWidth = 4.5;
          ctx.strokeRect(x, y, side, side);
          ctx.strokeStyle = INK;
          ctx.lineWidth = 1.5;
          ctx.setLineDash([5, 4]);
          ctx.strokeRect(x, y, side, side);
          ctx.setLineDash([]);
        }
        text("YOU", t.x, t.y - TANK_R - 14, duel ? ACCENT : INK, 13, "center", "700");
      }
    };

    /** A hull that is rebuilding, or one that is never coming back. */
    const drawDown = (t: Tank, idx: PlayerIndex, spawn: { x: number; y: number }) => {
      const out = t.lives <= 0;
      ctx.strokeStyle = out ? MUTED : SEAT_COLOR[idx];
      ctx.lineWidth = 2;
      ctx.setLineDash([6, 5]);
      ctx.strokeRect(spawn.x - TANK_R, spawn.y - TANK_R, TANK_R * 2, TANK_R * 2);
      ctx.setLineDash([]);
      if (out) {
        // Knocked out for good: the berth is struck through rather than counting.
        ctx.strokeStyle = MUTED;
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(spawn.x - TANK_R, spawn.y - TANK_R);
        ctx.lineTo(spawn.x + TANK_R, spawn.y + TANK_R);
        ctx.moveTo(spawn.x + TANK_R, spawn.y - TANK_R);
        ctx.lineTo(spawn.x - TANK_R, spawn.y + TANK_R);
        ctx.stroke();
      } else {
        text(String(Math.ceil(t.respawn / 60)), spawn.x, spawn.y - TANK_R - 10, INK, 18, "center", "700", MONO);
      }
    };

    const drawHud = (world: TanksWorld, me: Seat) => {
      const count = world.tanks.length;
      for (let idx = 0; idx < count; idx++) {
        const t = world.tanks[idx];
        // Two crews take the top corners, as they always have; three and four
        // fill the bottom ones, and the block mirrors so it reads outward.
        const right = idx % 2 === 1;
        const bottom = idx >= 2;
        const edge = right ? FIELD_W - 26 : 26;
        const nameY = bottom ? FIELD_H - 26 : 26;
        const pipY = bottom ? FIELD_H - 47 : 34;
        const barY = bottom ? FIELD_H - 58 : 53;
        const color = SEAT_COLOR[idx];
        const meta = hudRef.current.players[idx];
        const who = meta ? meta.name.slice(0, 12) : "open seat";
        const gone = t.lives <= 0;

        text(
          `${SEAT_NAME[idx]} · ${who}${idx === me && !hotseat ? " (you)" : ""}`.toUpperCase(),
          edge,
          nameY,
          gone ? MUTED : INK,
          11,
          right ? "right" : "left"
        );

        for (let l = 0; l < MAX_LIVES; l++) {
          const lx = right ? edge - 13 - l * 17 : edge + l * 17;
          if (l < t.lives) {
            // Black's pips get a white surround, so a full pip still reads as
            // solid next to the empty ones rather than as another outline.
            if (SEAT_EDGE[idx] !== INK) {
              ctx.fillStyle = CARD;
              ctx.fillRect(lx - 2, pipY - 2, 17, 17);
            }
            ctx.fillStyle = color;
            ctx.fillRect(lx, pipY, 13, 13);
          } else {
            ctx.strokeStyle = FAINT;
            ctx.lineWidth = 2;
            ctx.strokeRect(lx + 1, pipY + 1, 11, 11);
          }
        }

        // Reload. Every bar is shown: knowing which guns are hot is half the
        // game, and it's symmetric information.
        const barW = MAX_LIVES * 17 - 4;
        const x0 = right ? edge - barW : edge;
        const loaded = 1 - t.reload / RELOAD_TICKS;
        ctx.fillStyle = PAPER;
        ctx.fillRect(x0, barY, barW, 5);
        ctx.fillStyle = t.reload === 0 ? loadedTint(idx) : MUTED;
        if (right) ctx.fillRect(x0 + barW * (1 - loaded), barY, barW * loaded, 5);
        else ctx.fillRect(x0, barY, barW * loaded, 5);
        ctx.strokeStyle = INK;
        ctx.lineWidth = 1;
        ctx.strokeRect(x0 - 0.5, barY - 0.5, barW + 1, 6);
      }

      text(clock(MATCH_TICKS - world.tick), FIELD_W / 2, 34, INK, 22, "center", "700", MONO);

      // Hot-seat has no peer, so there is no connection worth reporting.
      if (!hotseat) {
        const n = hudRef.current.net;
        const rtt = n.rttMs === null ? "" : ` · ${Math.round(n.rttMs)} ms`;
        text(`${n.mode}${rtt}`, FIELD_W / 2, 52, MUTED, 11, "center", "500", MONO);
      }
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
      // The world is the authority on how many crews are in it.
      const live = world.tanks.length;
      const spawns = spawnsFor(live);

      const scale = Math.min(cssW / FIELD_W, cssH / FIELD_H);
      const ox = (cssW - FIELD_W * scale) / 2;
      const oy = (cssH - FIELD_H * scale) / 2;

      // --- input ------------------------------------------------------------
      const pointer = pointerRef.current;
      // The crosshair is recomputed from the live hull position every frame, so
      // the gun keeps tracking the cursor while you drive under it.
      const aimAt =
        pointer === null ? null : { x: (pointer.x - ox) / scale, y: (pointer.y - oy) / scale };

      /**
       * Resolve one control set into an absolute bearing. `tank` is the hull
       * that set drives — the pointer's bearing depends on where it sits, and
       * the keyboard bearing is seeded from the turret it takes over.
       */
      const layGun = (i: number, held: Held, tank: Tank): number | null => {
        if (held.aimCcw !== held.aimCw) {
          if (aimModeRef.current[i] !== "keys") keyAimRef.current[i] = tank.turret;
          keyAimRef.current[i] = wrap(
            keyAimRef.current[i] + (held.aimCw ? 1 : -1) * KEY_AIM_SPEED * elapsed
          );
          aimModeRef.current[i] = "keys";
        }
        if (aimModeRef.current[i] === "keys") return keyAimRef.current[i];
        // Only set 0 ever reaches the pointer; the rest have no mouse to consult.
        if (i === 0 && aimModeRef.current[0] === "pointer" && aimAt !== null) {
          return Math.atan2(aimAt.y - tank.y, aimAt.x - tank.x);
        }
        return null;
      };

      const commit = (held: Held, aim: number | null): TanksInput => ({
        turn: (held.right ? 1 : 0) - (held.left ? 1 : 0),
        drive: (held.fwd ? 1 : 0) - (held.back ? 1 : 0),
        aim,
        fire: held.fireKey || held.firePointer,
      });

      // Set 0 drives `mine` in both modes — hot-seat sits in seat 0.
      const aim = layGun(0, heldRef.current[0], mine);
      // One bearing per set, kept so each live gun can draw its own aim ray.
      const aims: (number | null)[] = [aim, null, null, null];
      if (hotseat) {
        // One keyboard, up to four seats: each set is published under its own.
        setInput(commit(heldRef.current[0], aim), 0);
        for (let i = 1; i < live; i++) {
          aims[i] = layGun(i, heldRef.current[i], world.tanks[i]);
          setInput(commit(heldRef.current[i], aims[i]), i);
        }
      } else {
        setInput(commit(heldRef.current[0], aim));
      }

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
      for (const s of spawns) ctx.strokeRect(s.x - 20, s.y - 20, 40, 40);

      // Walls and blocks are one system: everything black bounces a shell.
      ctx.fillStyle = INK;
      for (const s of WALLS) ctx.fillRect(s.x, s.y, s.w, s.h);
      for (const s of world.obstacles) ctx.fillRect(s.x, s.y, s.w, s.h);

      ctx.fillStyle = MUTED;
      for (const s of world.sparks) ctx.fillRect(s.x - 1.5, s.y - 1.5, 3, 3);

      // Aim ray: a short dashed reach from your own muzzle. Deliberately stops
      // well short of the wall — it shows where the barrel points, not where
      // the shell ends up. Working that out is the game.
      //
      // In hot-seat every ray is drawn, in seat colour rather than the
      // affordance colour: all the guns are "yours", so only the colour
      // separates them.
      const aimRay = (t: Tank, color: string) => {
        if (t.respawn !== 0 || t.lives <= 0) return;
        const dx = Math.cos(t.turret);
        const dy = Math.sin(t.turret);
        ctx.strokeStyle = color;
        ctx.lineWidth = 2;
        ctx.setLineDash([8, 8]);
        ctx.beginPath();
        ctx.moveTo(t.x + dx * 30, t.y + dy * 30);
        ctx.lineTo(t.x + dx * 120, t.y + dy * 120);
        ctx.stroke();
        ctx.setLineDash([]);
      };
      if (aim !== null) aimRay(mine, hotseat ? SEAT_COLOR[0] : ownTint(me));
      if (hotseat) for (let i = 1; i < live; i++) if (aims[i] !== null) aimRay(world.tanks[i], SEAT_COLOR[i]);

      /**
       * Shells. Every shell carries its owner's colour — with four crews firing,
       * whose shell that is matters as much as where it is going.
       *
       * The danger read is the shape, not the hue. An unbounced shell is a small
       * square, inert to the tank that fired it; once it has bounced it becomes a
       * bigger diamond on a white halo, and it will kill anyone it touches. That
       * used to be told in yellow, which stopped working the moment yellow became
       * a seat — and the halo has a second job, because it is also what makes
       * black's shells visible against black walls.
       */
      for (const b of world.shells) {
        const angle = Math.atan2(b.vy, b.vx);
        const color = SEAT_COLOR[b.owner] ?? P0;
        const armed = b.bounces > 0;
        ctx.save();
        ctx.translate(b.x, b.y);
        ctx.rotate(angle);

        // The trail: one line for a fresh shell, a longer double for an armed one.
        ctx.strokeStyle = color;
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(-22, 0);
        ctx.lineTo(-SHELL_R, 0);
        ctx.stroke();

        if (armed) {
          ctx.rotate(Math.PI / 4);
          const r = SHELL_R * 1.7;
          ctx.fillStyle = CARD;
          ctx.fillRect(-r - 2.5, -r - 2.5, (r + 2.5) * 2, (r + 2.5) * 2);
          ctx.fillStyle = color;
          ctx.fillRect(-r, -r, r * 2, r * 2);
          ctx.strokeStyle = INK;
          ctx.lineWidth = 2;
          ctx.strokeRect(-r + 1, -r + 1, r * 2 - 2, r * 2 - 2);
        } else {
          if (SEAT_EDGE[b.owner] !== INK) {
            ctx.fillStyle = CARD;
            ctx.fillRect(-SHELL_R - 2, -SHELL_R - 2, (SHELL_R + 2) * 2, (SHELL_R + 2) * 2);
          }
          ctx.fillStyle = color;
          ctx.fillRect(-SHELL_R, -SHELL_R, SHELL_R * 2, SHELL_R * 2);
          ctx.strokeStyle = INK;
          ctx.lineWidth = 2;
          ctx.strokeRect(-SHELL_R + 1, -SHELL_R + 1, SHELL_R * 2 - 2, SHELL_R * 2 - 2);
        }
        ctx.restore();
      }

      for (let idx = 0; idx < live; idx++) {
        const t = world.tanks[idx];
        if (t.respawn > 0) drawDown(t, idx, spawns[idx]);
        else drawTank(t, idx, world.tick, idx === me && !hotseat);
      }

      // Crosshair, last so nothing draws over it. A black seat's crosshair is
      // laid on a white one, so it still reads while you line a shot up on a wall.
      if (aimModeRef.current[0] === "pointer" && aimAt !== null) {
        const tint = ownTint(me);
        const passes: [string, number][] = tint === INK ? [[CARD, 5], [tint, 2]] : [[tint, 2]];
        for (const [color, width] of passes) {
          ctx.strokeStyle = color;
          ctx.lineWidth = width;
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
      }

      drawHud(world, me);

      // --- overlays ---------------------------------------------------------
      const hud = hudRef.current;
      const waiting = !hotseat && hud.presence.slice(0, live).some((there) => !there);
      if (waiting) {
        plaque(
          ctx,
          live === 2 ? "waiting for opponent" : "waiting for the field",
          `the arena opens when ${live === 2 ? "both" : `all ${live}`} seats are filled`,
          duel ? ACCENT : INK
        );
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
            winner === null
              ? "a draw"
              : hotseat
                ? `${SEAT_NAME[winner].toLowerCase()} wins`
                : winner === me
                  ? "you win"
                  : "you lose",
            winner === null
              ? live === 2
                ? "both hulls burning"
                : "the last hulls burned together"
              : live === 2
                ? // The duel reads yours first; a free-for-all reads in seat order.
                  `${world.tanks[me].lives} – ${world.tanks[me === 0 ? 1 : 0].lives} hulls left`
                : `${world.tanks.map((t) => t.lives).join(" – ")} hulls left`,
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
  }, [setInput, worldRef, hotseat, seats]);

  /* -------------------------------- chrome -------------------------------- */

  const status = !everyoneHere
    ? seats === 2
      ? "Waiting for the other seat"
      : `Waiting for ${seats} crews`
    : result.over
      ? result.winner === null
        ? "Both hulls burning — a draw."
        : hotseat
          ? `The arena belongs to ${SEAT_NAME[result.winner].toLowerCase()}.`
          : result.winner === seat
            ? "The arena is yours."
            : "You're out of hulls."
      : seats === 2
        ? "Three hulls each. Shells bounce twice — including back into you."
        : `Three hulls each, ${seats} crews, last one standing. Shells bounce twice — including back into you.`;

  return (
    <div className="mx-auto flex w-full max-w-[60rem] flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
        <Eyebrow>Tanks</Eyebrow>
        {hotseat ? (
          // Every seat's half of the keyboard, in its own colour. The colour is
          // a swatch rather than the type: yellow text on paper is unreadable,
          // and black text would say nothing at all.
          <span className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-[var(--muted)]">
            {SCHEMES.slice(0, seats).map((scheme, i) => (
              <span key={i} className="flex items-center gap-1.5">
                <span
                  aria-hidden
                  className="inline-block h-2.5 w-2.5 border border-[var(--ink)]"
                  style={{ backgroundColor: seatColor(i) }}
                />
                <b className="text-[var(--ink)]">{SEAT_NAME[i]}</b> {scheme.hint}
              </span>
            ))}
          </span>
        ) : (
          <span className="text-xs text-[var(--muted)]">
            W/S drive · A/D turn the hull · mouse aims, click or space fires · Q/E turn the turret
          </span>
        )}
      </div>

      <Panel inset className="p-2">
        <div
          ref={hostRef}
          className="relative w-full"
          style={{ aspectRatio: `${FIELD_W} / ${FIELD_H}`, backgroundColor: FAINT }}
        >
          <canvas
            ref={canvasRef}
            aria-label={
              hotseat
                ? `Tank arena, ${seats} players on one keyboard. ${SCHEMES.slice(0, seats)
                    .map((scheme, i) => `${SEAT_NAME[i].toLowerCase()}: ${scheme.hint}`)
                    .join(". ")}.`
                    .replace(/·/g, ",")
                    .replace(/↑\/↓/g, "up and down arrows")
                    .replace(/←\/→/g, "left and right arrows")
                : `Tank arena. You are seat ${seat + 1}, ${SEAT_NAME[seat]?.toLowerCase() ?? "red"}${
                    seats === 2 ? (seat === 0 ? ", on the left" : ", on the right") : ""
                  }. W and S drive, A and D turn the hull, Q and E turn the turret, space fires.`
            }
            role="img"
            // The cursor only means something when it lays the gun.
            className={`block h-full w-full select-none${hotseat ? "" : " cursor-crosshair"}`}
            style={{ touchAction: "none" }}
          />
        </div>
      </Panel>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <Eyebrow>Bank shots off the black</Eyebrow>
        <Eyebrow className="text-right">A shell drawn as a diamond has bounced — it kills anyone</Eyebrow>
      </div>

      <StatusLine tone={result.over ? "good" : everyoneHere ? "active" : "idle"}>
        {status}
      </StatusLine>
    </div>
  );
}
