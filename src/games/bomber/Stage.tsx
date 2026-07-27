"use client";

import { useEffect, useRef } from "react";
import { Eyebrow, Panel, StatusLine } from "@/components/ui";
import type { PlayerIndex, StageProps } from "@/games/types";
import {
  ARENA_H,
  ARENA_W,
  CELL,
  COLS,
  EMPTY,
  FIELD_H,
  FIELD_W,
  FLAME_TICKS,
  FUSE_TICKS,
  HARD,
  HUD_H,
  MAX_LIVES,
  PLAYER_R,
  ROWS,
  SPAWN_CELLS,
  SUDDEN_START,
  cellIndex,
  type BomberInput,
  type BomberWorld,
  type Bomber,
  type PowerKind,
} from "./engine";

/**
 * The maze. Everything inside the frame is drawn by hand at 60fps from
 * `worldRef.current`; React only owns the chrome around the canvas.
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

const SEAT_COLOR = [P0, P1] as const;
const SEAT_NAME = ["RED", "BLUE"] as const;

const FONT = 'ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif';
const MONO = "ui-monospace, SFMono-Regular, Menlo, monospace";

/** Retina is worth paying for; a 3x phone buffer is not. */
const MAX_DPR = 2;

type Held = { up: boolean; down: boolean; left: boolean; right: boolean; drop: boolean };

function noKeys(): Held {
  return { up: false, down: false, left: false, right: false, drop: false };
}

export default function BomberStage({
  worldRef,
  seat,
  setInput,
  hotseat,
  net,
  players,
  presence,
  result,
}: StageProps<BomberWorld, BomberInput>) {
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const hot = hotseat === true;

  /**
   * Keys down right now, one set per seat. Online only slot 0 is ever written
   * — both clusters drive the single local bomber, as they always have — and
   * it's published without a seat. In hot-seat the keyboard is split in two and
   * each slot is published against the seat it belongs to.
   */
  const heldRef = useRef<[Held, Held]>([noKeys(), noKeys()]);
  const resizeRef = useRef(true);

  /** Chrome the draw loop needs but that changes at React's pace, not 60fps. */
  const hudRef = useRef({ net, players, presence, result });
  useEffect(() => {
    hudRef.current = { net, players, presence, result };
  });

  /* ------------------------------- input -------------------------------- */

  useEffect(() => {
    const held = heldRef.current;
    // WASD and space are seat 0's half of the keyboard; the arrows and right
    // shift are seat 1's. Online there is no second player, so both clusters
    // land in the same slot and the split never happens.
    const wasd = held[0];
    const arrows = hot ? held[1] : held[0];
    /** Seat 1's drop key. Bound only in hot-seat — online it isn't a game key. */
    const isDropRight = (code: string) => hot && (code === "ShiftRight" || code === "Slash");

    const isTyping = (target: EventTarget | null) =>
      target instanceof HTMLElement &&
      (target.isContentEditable ||
        target.tagName === "INPUT" ||
        target.tagName === "TEXTAREA" ||
        target.tagName === "SELECT");

    const onKey = (e: KeyboardEvent, down: boolean) => {
      if (isTyping(e.target)) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      switch (e.code) {
        case "KeyW":
          wasd.up = down;
          break;
        case "KeyS":
          wasd.down = down;
          break;
        case "KeyA":
          wasd.left = down;
          break;
        case "KeyD":
          wasd.right = down;
          break;
        case "Space":
          wasd.drop = down;
          break;
        case "ArrowUp":
          arrows.up = down;
          break;
        case "ArrowDown":
          arrows.down = down;
          break;
        case "ArrowLeft":
          arrows.left = down;
          break;
        case "ArrowRight":
          arrows.right = down;
          break;
        default:
          // `/` would otherwise open the browser's quick-find, so it is claimed
          // here rather than left to fall through.
          if (!isDropRight(e.code)) return;
          arrows.drop = down;
          break;
      }
      // Only once we know it's ours, so the page still scrolls otherwise.
      e.preventDefault();
    };

    const onKeyDown = (e: KeyboardEvent) => {
      // Auto-repeat would re-fire the drop edge; swallow it but keep the scroll off.
      if (e.repeat) {
        if (e.code === "Space" || e.code.startsWith("Arrow") || isDropRight(e.code)) {
          e.preventDefault();
        }
        return;
      }
      onKey(e, true);
    };
    const onKeyUp = (e: KeyboardEvent) => onKey(e, false);

    // Releasing everything on blur stops a held direction sticking mid-run.
    // Cleared in place, not replaced: the two clusters above hold references.
    const onBlur = () => {
      for (const set of held) {
        set.up = false;
        set.down = false;
        set.left = false;
        set.right = false;
        set.drop = false;
      }
    };

    window.addEventListener("keydown", onKeyDown, { passive: false });
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", onBlur);
    };
  }, [hot]);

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
    let scale = 1;
    let ox = 0;
    let oy = 0;

    const observer = new ResizeObserver(() => {
      resizeRef.current = true;
    });
    observer.observe(wrap);

    const applySize = () => {
      dpr = Math.min(window.devicePixelRatio || 1, MAX_DPR);
      cssW = Math.max(1, wrap.clientWidth);
      cssH = Math.max(1, wrap.clientHeight);
      canvas.width = Math.round(cssW * dpr);
      canvas.height = Math.round(cssH * dpr);
      canvas.style.width = `${cssW}px`;
      canvas.style.height = `${cssH}px`;
      scale = Math.min(cssW / FIELD_W, cssH / FIELD_H);
      ox = (cssW - FIELD_W * scale) / 2;
      oy = (cssH - FIELD_H * scale) / 2;
    };

    const text = (
      s: string,
      x: number,
      y: number,
      color: string,
      size: number,
      align: CanvasTextAlign = "left",
      weight = "600",
      family = FONT
    ) => {
      ctx.fillStyle = color;
      ctx.font = `${weight} ${size}px ${family}`;
      ctx.textAlign = align;
      ctx.textBaseline = "alphabetic";
      ctx.fillText(s, x, y);
    };

    const panel = (x: number, y: number, w: number, h: number) => {
      ctx.fillStyle = CARD;
      ctx.fillRect(x, y, w, h);
      ctx.lineWidth = 4;
      ctx.strokeStyle = INK;
      ctx.strokeRect(x + 2, y + 2, w - 4, h - 4);
      // The yellow bar is the system's "look here" mark, never a player's colour.
      ctx.fillStyle = ACCENT;
      ctx.fillRect(x, y, w, 8);
    };

    /** The three pickups, drawn the same size in the HUD and in the maze. */
    const glyph = (kind: PowerKind, cx: number, cy: number, s: number, color: string) => {
      ctx.fillStyle = color;
      ctx.strokeStyle = color;
      if (kind === "bomb") {
        ctx.beginPath();
        ctx.arc(cx, cy + s * 0.08, s * 0.34, 0, Math.PI * 2);
        ctx.fill();
        ctx.lineWidth = Math.max(1.5, s * 0.1);
        ctx.beginPath();
        ctx.moveTo(cx + s * 0.14, cy - s * 0.24);
        ctx.lineTo(cx + s * 0.36, cy - s * 0.46);
        ctx.stroke();
      } else if (kind === "fire") {
        const t = s * 0.18;
        ctx.fillRect(cx - s * 0.44, cy - t / 2, s * 0.88, t);
        ctx.fillRect(cx - t / 2, cy - s * 0.44, t, s * 0.88);
      } else {
        for (let i = 0; i < 2; i++) {
          const x = cx - s * 0.36 + i * s * 0.38;
          ctx.beginPath();
          ctx.moveTo(x, cy - s * 0.38);
          ctx.lineTo(x + s * 0.34, cy);
          ctx.lineTo(x, cy + s * 0.38);
          ctx.closePath();
          ctx.fill();
        }
      }
    };

    /* -------------------------------- HUD -------------------------------- */

    const drawHud = (world: BomberWorld) => {
      ctx.fillStyle = CARD;
      ctx.fillRect(0, 0, FIELD_W, HUD_H);
      ctx.strokeStyle = INK;
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.moveTo(0, HUD_H - 1.5);
      ctx.lineTo(FIELD_W, HUD_H - 1.5);
      ctx.stroke();

      for (let i = 0; i < 2; i++) {
        const s: PlayerIndex = i === 0 ? 0 : 1;
        const b = world.bombers[s];
        const right = s === 1;
        const edge = right ? FIELD_W - 16 : 16;
        const color = SEAT_COLOR[s];
        const meta = hudRef.current.players[s];
        const who = meta ? meta.name.slice(0, 10) : "open seat";
        // "(you)" is a lie when both players are sitting at this keyboard.
        text(
          `${SEAT_NAME[s]} · ${who}${!hot && s === seat ? " (you)" : ""}`.toUpperCase(),
          edge,
          22,
          color,
          11,
          right ? "right" : "left",
          "700"
        );

        // Lives as filled pips; spent ones stay as hollow outlines.
        for (let l = 0; l < MAX_LIVES; l++) {
          const x = right ? FIELD_W - 27 - l * 15 : 16 + l * 15;
          if (l < b.lives) {
            ctx.fillStyle = color;
            ctx.fillRect(x, 32, 11, 11);
          } else {
            ctx.strokeStyle = FAINT;
            ctx.lineWidth = 2;
            ctx.strokeRect(x + 1, 33, 9, 9);
          }
        }

        // Loadout: what the soft blocks have given them so far.
        const stats: [PowerKind, number][] = [
          ["bomb", b.bombCap],
          ["fire", b.radius],
          ["speed", b.boots],
        ];
        const base = right ? FIELD_W - 78 : 67;
        for (let k = 0; k < stats.length; k++) {
          const [kind, n] = stats[k];
          const x = right ? base - k * 44 : base + k * 44;
          glyph(kind, x, 38, 15, INK);
          text(String(n), x + 11, 43, INK, 13, "left", "700", MONO);
        }
      }

      // Sudden death is the clock everyone should be watching.
      const left = SUDDEN_START - world.tick;
      if (world.closing > 0) {
        ctx.fillStyle = ACCENT;
        ctx.fillRect(FIELD_W / 2 - 66, 14, 132, 20);
        text("SUDDEN DEATH", FIELD_W / 2, 29, INK, 12, "center", "700");
      } else {
        const secs = Math.max(0, Math.ceil(left / 60));
        text("WALLS CLOSE IN", FIELD_W / 2, 22, MUTED, 10, "center", "600");
        text(
          `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, "0")}`,
          FIELD_W / 2,
          42,
          left < 60 * 15 ? P0 : INK,
          18,
          "center",
          "700",
          MONO
        );
      }

      // Hot-seat has no wire, so there is no honest number to print here.
      if (!hot) {
        const n = hudRef.current.net;
        const rtt = n.rttMs === null ? "" : ` · ${Math.round(n.rttMs)} ms`;
        text(`${n.mode}${rtt}`, FIELD_W / 2, 58, MUTED, 11, "center", "500", MONO);
      }
    };

    /* ------------------------------- arena -------------------------------- */

    const drawGrid = (world: BomberWorld) => {
      ctx.fillStyle = PAPER;
      ctx.fillRect(0, 0, ARENA_W, ARENA_H);

      // A faint lattice so the grid reads even where the maze is open.
      ctx.strokeStyle = FAINT;
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (let cx = 1; cx < COLS; cx++) {
        ctx.moveTo(cx * CELL + 0.5, 0);
        ctx.lineTo(cx * CELL + 0.5, ARENA_H);
      }
      for (let cy = 1; cy < ROWS; cy++) {
        ctx.moveTo(0, cy * CELL + 0.5);
        ctx.lineTo(ARENA_W, cy * CELL + 0.5);
      }
      ctx.stroke();

      // Spawn corners, so a respawn is never a surprise.
      ctx.strokeStyle = FAINT;
      ctx.lineWidth = 3;
      for (let i = 0; i < 2; i++) {
        const [sx, sy] = SPAWN_CELLS[i];
        ctx.strokeRect(sx * CELL + 6, sy * CELL + 6, CELL - 12, CELL - 12);
      }

      for (let cy = 0; cy < ROWS; cy++) {
        for (let cx = 0; cx < COLS; cx++) {
          const tile = world.tiles[cellIndex(cx, cy)];
          if (tile === EMPTY) continue;
          const x = cx * CELL;
          const y = cy * CELL;
          if (tile === HARD) {
            // Structure is black. Nothing gets through it.
            ctx.fillStyle = INK;
            ctx.fillRect(x, y, CELL, CELL);
            ctx.fillStyle = PAPER;
            ctx.fillRect(x + 6, y + 6, CELL - 12, 3);
          } else {
            ctx.fillStyle = FAINT;
            ctx.fillRect(x + 2, y + 2, CELL - 4, CELL - 4);
            ctx.strokeStyle = INK;
            ctx.lineWidth = 2;
            ctx.strokeRect(x + 3, y + 3, CELL - 6, CELL - 6);
          }
        }
      }
    };

    const drawPowerups = (world: BomberWorld) => {
      for (const p of world.powerups) {
        const x = p.cx * CELL;
        const y = p.cy * CELL;
        ctx.fillStyle = ACCENT;
        ctx.fillRect(x + 8, y + 8, CELL - 16, CELL - 16);
        ctx.strokeStyle = INK;
        ctx.lineWidth = 3;
        ctx.strokeRect(x + 9.5, y + 9.5, CELL - 19, CELL - 19);
        glyph(p.kind, x + CELL / 2, y + CELL / 2, 18, INK);
      }
    };

    const drawBombs = (world: BomberWorld) => {
      for (const b of world.bombs) {
        const cx = b.cx * CELL + CELL / 2;
        const cy = b.cy * CELL + CELL / 2;
        // The pulse is the fuse: slow at first, frantic at the end.
        const t = 1 - b.fuse / FUSE_TICKS;
        const beat = Math.floor(b.fuse / Math.max(4, Math.round(20 - t * 16))) % 2 === 0;
        const r = beat ? 15 : 13;

        ctx.fillStyle = INK;
        ctx.beginPath();
        ctx.arc(cx, cy, r, 0, Math.PI * 2);
        ctx.fill();

        // A ring in the owner's colour: you always know whose bomb you're near.
        ctx.strokeStyle = SEAT_COLOR[b.owner];
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.arc(cx, cy, r + 3, 0, Math.PI * 2);
        ctx.stroke();

        ctx.fillStyle = ACCENT;
        ctx.fillRect(cx + 4, cy - r - 7, 5, 6);
      }
    };

    const drawFlames = (world: BomberWorld) => {
      for (const f of world.flames) {
        const x = f.cx * CELL;
        const y = f.cy * CELL;
        // Fading is a shrink, not an alpha ramp — flat fills only.
        const k = f.life / FLAME_TICKS;
        const pad = Math.round((1 - k) * 9);
        ctx.fillStyle = ACCENT;
        if (f.axis === 1) ctx.fillRect(x, y + pad + 2, CELL, CELL - pad * 2 - 4);
        else if (f.axis === 2) ctx.fillRect(x + pad + 2, y, CELL - pad * 2 - 4, CELL);
        else ctx.fillRect(x + pad, y + pad, CELL - pad * 2, CELL - pad * 2);

        ctx.fillStyle = INK;
        ctx.fillRect(x + CELL / 2 - 3, y + CELL / 2 - 3, 6, 6);
      }
    };

    const drawBomber = (b: Bomber, s: PlayerIndex, tick: number) => {
      const size = PLAYER_R * 2;
      const x = b.x - PLAYER_R;
      const y = b.y - PLAYER_R;
      const color = SEAT_COLOR[s];
      const blinking = b.invuln > 0 && tick % 10 < 5;

      if (blinking) {
        ctx.strokeStyle = color;
        ctx.lineWidth = 3;
        ctx.strokeRect(x + 1.5, y + 1.5, size - 3, size - 3);
      } else {
        ctx.fillStyle = color;
        ctx.fillRect(x, y, size, size);
        ctx.strokeStyle = INK;
        ctx.lineWidth = 3;
        ctx.strokeRect(x + 1.5, y + 1.5, size - 3, size - 3);

        // A pip on the leading edge — the only cue for which way you're facing.
        ctx.fillStyle = INK;
        const px = b.facing === 1 ? x + size - 9 : b.facing === 3 ? x + 3 : b.x - 3;
        const py = b.facing === 2 ? y + size - 9 : b.facing === 0 ? y + 3 : b.y - 3;
        ctx.fillRect(px, py, 6, 6);
      }

      // The "you are here" chevron only means something when one of the two is
      // yours; in hot-seat both are, and the seat colours already say which.
      if (!hot && s === seat) {
        ctx.fillStyle = ACCENT;
        ctx.beginPath();
        ctx.moveTo(b.x - 7, y - 14);
        ctx.lineTo(b.x + 7, y - 14);
        ctx.lineTo(b.x, y - 5);
        ctx.closePath();
        ctx.fill();
      }
    };

    const drawDown = (b: Bomber, s: PlayerIndex) => {
      const [sx, sy] = SPAWN_CELLS[s];
      ctx.strokeStyle = SEAT_COLOR[s];
      ctx.lineWidth = 3;
      ctx.setLineDash([6, 5]);
      ctx.strokeRect(sx * CELL + 9, sy * CELL + 9, CELL - 18, CELL - 18);
      ctx.setLineDash([]);
      if (b.lives > 0) {
        text(
          String(Math.ceil(b.respawn / 60)),
          sx * CELL + CELL / 2,
          sy * CELL - 6,
          INK,
          17,
          "center",
          "700",
          MONO
        );
      }
    };

    /* ------------------------------ the frame ----------------------------- */

    const draw = () => {
      frame = requestAnimationFrame(draw);
      if (resizeRef.current) {
        resizeRef.current = false;
        applySize();
      }
      const world = worldRef.current;
      if (!world) return;
      const hud = hudRef.current;

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.fillStyle = CARD;
      ctx.fillRect(0, 0, cssW, cssH);

      ctx.save();
      ctx.translate(ox, oy);
      ctx.scale(scale, scale);
      ctx.beginPath();
      ctx.rect(0, 0, FIELD_W, FIELD_H);
      ctx.clip();

      drawHud(world);

      ctx.save();
      ctx.translate(0, HUD_H);
      drawGrid(world);
      drawPowerups(world);
      drawBombs(world);
      drawFlames(world);
      for (let i = 0; i < 2; i++) {
        const s: PlayerIndex = i === 0 ? 0 : 1;
        const b = world.bombers[s];
        if (b.respawn > 0) drawDown(b, s);
        else drawBomber(b, s, world.tick);
      }
      ctx.restore();

      // --- overlays ---------------------------------------------------------
      // Hot-seat fills both seats from the first frame; nobody is being waited on.
      if (!hot && (!hud.presence[0] || !hud.presence[1])) {
        const w = 440;
        const h = 118;
        const x = (FIELD_W - w) / 2;
        const y = HUD_H + (ARENA_H - h) / 2;
        ctx.fillStyle = "rgba(20, 19, 16, 0.55)";
        ctx.fillRect(0, HUD_H, FIELD_W, ARENA_H);
        panel(x, y, w, h);
        text("WAITING FOR OPPONENT", FIELD_W / 2, y + 60, INK, 22, "center", "700");
        text("The maze opens when both seats are filled.", FIELD_W / 2, y + 88, MUTED, 13, "center", "500");
      } else if (world.over || hud.result.over) {
        // The world knows first; the server's result is the backstop.
        const winner: PlayerIndex | null = world.over
          ? world.winner
          : hud.result.over
            ? hud.result.winner
            : null;
        const w = 440;
        const h = 118;
        const x = (FIELD_W - w) / 2;
        const y = HUD_H + (ARENA_H - h) / 2;
        ctx.fillStyle = "rgba(20, 19, 16, 0.55)";
        ctx.fillRect(0, HUD_H, FIELD_W, ARENA_H);
        panel(x, y, w, h);
        const title =
          winner === null
            ? "DOUBLE KNOCKOUT"
            : !hot && winner === seat
              ? "YOU WIN"
              : `${SEAT_NAME[winner]} WINS`;
        text(title, FIELD_W / 2, y + 62, winner === null ? INK : SEAT_COLOR[winner], 30, "center", "700");
        text(
          winner === null ? "The same blast took you both." : "Three lives down — match over.",
          FIELD_W / 2,
          y + 90,
          MUTED,
          13,
          "center",
          "500"
        );
      }

      ctx.restore();

      // Field border, drawn in screen space so it stays crisp.
      ctx.strokeStyle = INK;
      ctx.lineWidth = 3;
      ctx.strokeRect(ox + 1.5, oy + 1.5, FIELD_W * scale - 3, FIELD_H * scale - 3);

      // Published as a fresh object each frame; the held sets are mutable and
      // handing one over would let a later keypress rewrite an input already sent.
      const held = heldRef.current;
      if (hot) {
        setInput({ ...held[0] }, 0);
        setInput({ ...held[1] }, 1);
      } else {
        setInput({ ...held[0] });
      }
    };

    frame = requestAnimationFrame(draw);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
    };
  }, [worldRef, seat, setInput, hot]);

  /* -------------------------------- chrome ------------------------------- */

  const opponentHere = presence[seat === 0 ? 1 : 0];
  const status = result.over
    ? result.winner === null
      ? "Caught in the same blast — a draw."
      : hot
        ? `The maze belongs to ${result.winner === 0 ? "red" : "blue"}.`
        : result.winner === seat
          ? "The maze is yours."
          : "You're out of lives."
    : opponentHere
      ? "Three lives each. Mind your own fuse."
      : "Waiting for your opponent…";
  const tone = result.over ? "good" : opponentHere ? "active" : "idle";

  return (
    <div className="flex w-full flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
        <Eyebrow>Fuse</Eyebrow>
        {/* Hot-seat splits the keyboard, so each half is named in its own
            seat's colour — nobody should have to guess which end is theirs. */}
        {hot ? (
          <span className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-[var(--muted)]">
            <span>
              <span className="font-semibold text-[var(--p0)]">RED</span> W A S D · space drops
            </span>
            <span>
              <span className="font-semibold text-[var(--p1)]">BLUE</span> ← ↑ → ↓ · right shift drops
            </span>
          </span>
        ) : (
          <span className="text-xs text-[var(--muted)]">
            WASD or arrows move · space drops a bomb · blasts kill whoever laid them
          </span>
        )}
      </div>

      <Panel inset className="p-2">
        <div
          ref={wrapRef}
          className="relative max-h-[76vh] w-full"
          style={{ aspectRatio: `${FIELD_W} / ${FIELD_H}` }}
        >
          <canvas
            ref={canvasRef}
            role="img"
            aria-label={
              hot
                ? "Bomberman maze. Two players on one keyboard: red, top-left, moves with W, A, S and D and drops a bomb with space; blue, bottom-right, moves with the arrow keys and drops a bomb with right shift."
                : `Bomberman maze. You are seat ${seat + 1}, ${
                    seat === 0 ? "red in the top-left corner" : "blue in the bottom-right corner"
                  }. Move with the arrow keys or WASD and press space to drop a bomb.`
            }
            className="block h-full w-full select-none touch-none"
          />
        </div>
      </Panel>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <Eyebrow>Soft blocks hide more bombs, longer blasts and speed</Eyebrow>
        <Eyebrow>The walls close in after 75 seconds</Eyebrow>
      </div>

      <StatusLine tone={tone}>{status}</StatusLine>
    </div>
  );
}
