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

const SEAT_COLOR = [P0, P1, ACCENT, INK] as const;
const SEAT_NAME = ["RED", "BLUE", "YELLOW", "BLACK"] as const;
const SEAT_WORD = ["red", "blue", "yellow", "black"] as const;

/**
 * Seats 2 and 3 spend the last of the palette, and both land on a colour the
 * arena already uses: yellow is flame and pickups, black is pillars. Colour
 * alone can no longer carry a bomber, so every box is drawn as fill + border +
 * a white keyline outside it, and the border flips to white on the black seat.
 * The result is that each bomber keeps a silhouette against the one surface it
 * would otherwise dissolve into.
 */
const SEAT_EDGE = [INK, INK, INK, CARD] as const;
/** The facing pip, and anything else drawn on top of the fill. */
const SEAT_MARK = [INK, INK, INK, CARD] as const;
/**
 * What backs a thin mark drawn in the seat colour — a bomb's owner ring, a
 * downed player's outline. White for three of the seats, which is invisible on
 * paper and saves the black one from disappearing into a black bomb; ink for
 * the yellow seat, whose marks would otherwise be lost the moment they crossed
 * a flame or a pickup.
 */
const SEAT_BACK = [CARD, CARD, INK, CARD] as const;

/**
 * Hot-seat clusters, in code order: up, down, left, right. Four people at one
 * keyboard need four patches of it they can find by feel, so each seat gets a
 * cross of keys and a drop button beside its own hand.
 */
const CLUSTERS: readonly {
  move: readonly string[];
  drop: readonly string[];
  hint: string;
  key: string;
  spoken: string;
}[] = [
  {
    move: ["KeyW", "KeyS", "KeyA", "KeyD"],
    drop: ["Space"],
    hint: "W A S D",
    key: "space",
    spoken: "W, A, S and D",
  },
  {
    move: ["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"],
    drop: ["ShiftRight", "Slash"],
    hint: "← ↑ → ↓",
    key: "right shift",
    spoken: "the arrow keys",
  },
  {
    move: ["KeyI", "KeyK", "KeyJ", "KeyL"],
    drop: ["KeyO"],
    hint: "I J K L",
    key: "O",
    spoken: "I, J, K and L",
  },
  {
    move: ["KeyT", "KeyG", "KeyF", "KeyH"],
    drop: ["KeyR"],
    hint: "T F G H",
    key: "R",
    spoken: "T, F, G and H",
  },
];

/** The corner each seat opens on, in seat order. */
const CORNER = ["top-left", "bottom-right", "top-right", "bottom-left"] as const;

/**
 * Seat labels in the page chrome are chips, not coloured type: yellow text on
 * paper is barely there and black text says nothing about which seat it is.
 * Filled, they read at any size and the colour is unmistakable.
 */
const CHIP = [
  { background: "var(--p0)", color: "var(--card)" },
  { background: "var(--p1)", color: "var(--card)" },
  { background: "var(--accent)", color: "var(--ink)" },
  { background: "var(--ink)", color: "var(--card)" },
] as const;

const FONT = 'ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif';
const MONO = "ui-monospace, SFMono-Regular, Menlo, monospace";

/** Retina is worth paying for; a 3x phone buffer is not. */
const MAX_DPR = 2;

type Held = { up: boolean; down: boolean; left: boolean; right: boolean; drop: boolean };
type Axis = "up" | "down" | "left" | "right";
const AXES: readonly Axis[] = ["up", "down", "left", "right"];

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
  playerCount,
  result,
}: StageProps<BomberWorld, BomberInput>) {
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const hot = hotseat === true;
  const seats = Math.max(2, Math.min(CLUSTERS.length, playerCount));

  /**
   * Keys down right now, one set per seat. Online only slot 0 is ever written
   * — WASD and the arrows both drive the single local bomber, as they always
   * have — and it's published without a seat. In hot-seat the keyboard is split
   * as many ways as the match has seats, and each slot is published against the
   * seat it belongs to.
   */
  const heldRef = useRef<Held[]>(CLUSTERS.map(() => noKeys()));
  const resizeRef = useRef(true);

  /** Chrome the draw loop needs but that changes at React's pace, not 60fps. */
  const hudRef = useRef({ net, players, presence, result });
  useEffect(() => {
    hudRef.current = { net, players, presence, result };
  });

  /* ------------------------------- input -------------------------------- */

  useEffect(() => {
    const held = heldRef.current;

    /**
     * Every binding is on `event.code`, the physical key, not `event.key`, the
     * character it produces. Four people sharing one keyboard are sharing its
     * geography — WASD, the arrows, IJKL and TFGH are four clusters you can
     * find by feel — and only `code` keeps them in those places on a layout
     * that isn't QWERTY.
     */
    const binds = new Map<string, [Held, Axis | "drop"]>();
    const claim = (cluster: (typeof CLUSTERS)[number], set: Held, withDrop: boolean) => {
      cluster.move.forEach((code, i) => binds.set(code, [set, AXES[i]]));
      if (withDrop) for (const code of cluster.drop) binds.set(code, [set, "drop"]);
    };

    // Online there is only ever one local bomber, so WASD and the arrows both
    // land in slot 0 and the split never happens. Seat 1's drop keys are game
    // keys only in hot-seat: `/` would otherwise take the browser's quick-find
    // away from someone who has no second bomber to drop for.
    claim(CLUSTERS[0], held[0], true);
    claim(CLUSTERS[1], hot ? held[1] : held[0], hot);
    if (hot) for (let s = 2; s < seats; s++) claim(CLUSTERS[s], held[s], true);

    const isTyping = (target: EventTarget | null) =>
      target instanceof HTMLElement &&
      (target.isContentEditable ||
        target.tagName === "INPUT" ||
        target.tagName === "TEXTAREA" ||
        target.tagName === "SELECT");

    const onKey = (e: KeyboardEvent, down: boolean) => {
      if (isTyping(e.target)) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const bound = binds.get(e.code);
      if (!bound) return;
      const [set, field] = bound;
      set[field] = down;
      // Only once we know it's ours, so the page still scrolls otherwise.
      e.preventDefault();
    };

    const onKeyDown = (e: KeyboardEvent) => {
      // Auto-repeat would re-fire the drop edge; swallow it but keep the scroll off.
      if (e.repeat) {
        if (!isTyping(e.target) && binds.has(e.code)) e.preventDefault();
        return;
      }
      onKey(e, true);
    };
    const onKeyUp = (e: KeyboardEvent) => onKey(e, false);

    // Releasing everything on blur stops a held direction sticking mid-run.
    // Cleared in place, not replaced: the bindings above hold references.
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
  }, [hot, seats]);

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

    /**
     * One seat's name, lives and loadout. A duel gets the full-width pair it
     * always had, one at each edge; three or four are stacked two to a side in
     * the same band, compressed rather than given more of the screen — the
     * arena is worth more than the chrome.
     */
    const drawSeatPanel = (world: BomberWorld, s: PlayerIndex, right: boolean, top: number, compact: boolean) => {
      const b = world.bombers[s];
      if (!b) return;
      const edge = right ? FIELD_W - 16 : 16;
      const color = SEAT_COLOR[s];
      const meta = hudRef.current.players[s];
      const who = meta ? meta.name.slice(0, compact ? 8 : 10) : "open seat";
      // "(you)" is a lie when every player is sitting at this keyboard.
      const label = `${SEAT_NAME[s]} · ${who}${!hot && s === seat ? " (you)" : ""}`.toUpperCase();

      if (compact) {
        // The name is set in ink and the seat colour moved into a swatch beside
        // it. Yellow type on a white card is barely there, and black type would
        // say nothing at all about which seat it named.
        const sx = right ? edge - 11 : edge;
        ctx.fillStyle = color;
        ctx.fillRect(sx, top + 3, 11, 11);
        ctx.strokeStyle = INK;
        ctx.lineWidth = 1.5;
        ctx.strokeRect(sx + 0.75, top + 3.75, 9.5, 9.5);
        const tx = right ? edge - 16 : edge + 16;
        text(label, tx, top + 12, b.lives > 0 ? INK : MUTED, 10, right ? "right" : "left", "700");
      } else {
        text(label, edge, top + 22, color, 11, right ? "right" : "left", "700");
      }

      const pip = compact ? 9 : 11;
      const pipGap = compact ? 13 : 15;
      const pipY = top + (compact ? 16 : 32);
      // Lives as filled pips; spent ones stay as hollow outlines.
      for (let l = 0; l < MAX_LIVES; l++) {
        const x = right ? FIELD_W - 16 - pip - l * pipGap : 16 + l * pipGap;
        if (l < b.lives) {
          ctx.fillStyle = color;
          ctx.fillRect(x, pipY, pip, pip);
          // The black seat's pips would be lost against a rule or a border.
          if (color === INK || color === ACCENT) {
            ctx.strokeStyle = color === INK ? FAINT : INK;
            ctx.lineWidth = 1;
            ctx.strokeRect(x + 0.5, pipY + 0.5, pip - 1, pip - 1);
          }
        } else {
          ctx.strokeStyle = FAINT;
          ctx.lineWidth = 2;
          ctx.strokeRect(x + 1, pipY + 1, pip - 2, pip - 2);
        }
      }

      // Loadout: what the soft blocks have given them so far.
      const stats: [PowerKind, number][] = [
        ["bomb", b.bombCap],
        ["fire", b.radius],
        ["speed", b.boots],
      ];
      const statGap = compact ? 38 : 44;
      const base = compact ? (right ? FIELD_W - 68 : 65) : right ? FIELD_W - 78 : 67;
      const glyphSize = compact ? 12 : 15;
      for (let k = 0; k < stats.length; k++) {
        const [kind, n] = stats[k];
        const x = right ? base - k * statGap : base + k * statGap;
        glyph(kind, x, top + (compact ? 21 : 38), glyphSize, INK);
        text(String(n), x + (compact ? 9 : 11), top + (compact ? 25 : 43), INK, compact ? 11 : 13, "left", "700", MONO);
      }
    };

    const drawHud = (world: BomberWorld) => {
      ctx.fillStyle = CARD;
      ctx.fillRect(0, 0, FIELD_W, HUD_H);
      ctx.strokeStyle = INK;
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.moveTo(0, HUD_H - 1.5);
      ctx.lineTo(FIELD_W, HUD_H - 1.5);
      ctx.stroke();

      const n = world.bombers.length;
      if (n <= 2) {
        drawSeatPanel(world, 0, false, 0, false);
        drawSeatPanel(world, 1, true, 0, false);
      } else {
        // Each panel sits where its bomber spawns — seat 0 top-left, 2 top-right,
        // 3 bottom-left, 1 bottom-right — so the HUD is a map of the arena and
        // you never have to learn which stripe is yours.
        const slots: [PlayerIndex, boolean, number][] = [
          [0, false, 2],
          [2, true, 2],
          [3, false, 34],
          [1, true, 34],
        ];
        for (const [s, right, top] of slots) if (s < n) drawSeatPanel(world, s, right, top, true);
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

      // Spawn corners, so a respawn is never a surprise. Only the corners in
      // play are marked — an empty corner in a three-player game is just floor.
      ctx.strokeStyle = FAINT;
      ctx.lineWidth = 3;
      for (let i = 0; i < world.bombers.length; i++) {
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
        // It goes over a backing ring, which is the only reason the black seat's
        // ring can be seen at all on a black bomb.
        ctx.strokeStyle = SEAT_BACK[b.owner];
        ctx.lineWidth = 5;
        ctx.beginPath();
        ctx.arc(cx, cy, r + 3, 0, Math.PI * 2);
        ctx.stroke();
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

      // The keyline, outside the box and drawn whatever else happens. A yellow
      // bomber standing in yellow flame and a black bomber against a black
      // pillar both have no edge without it, and "am I about to die" is the
      // only question this game asks.
      ctx.strokeStyle = CARD;
      ctx.lineWidth = 3;
      ctx.strokeRect(x - 1.5, y - 1.5, size + 3, size + 3);

      if (blinking) {
        ctx.strokeStyle = color;
        ctx.lineWidth = 3;
        ctx.strokeRect(x + 1.5, y + 1.5, size - 3, size - 3);
      } else {
        ctx.fillStyle = color;
        ctx.fillRect(x, y, size, size);
        // Ink border on the light fills; white on the black seat, where an ink
        // one would simply be more of the same square.
        ctx.strokeStyle = SEAT_EDGE[s];
        ctx.lineWidth = 3;
        ctx.strokeRect(x + 1.5, y + 1.5, size - 3, size - 3);

        // A pip on the leading edge — the only cue for which way you're facing.
        ctx.fillStyle = SEAT_MARK[s];
        const px = b.facing === 1 ? x + size - 9 : b.facing === 3 ? x + 3 : b.x - 3;
        const py = b.facing === 2 ? y + size - 9 : b.facing === 0 ? y + 3 : b.y - 3;
        ctx.fillRect(px, py, 6, 6);
      }

      // The "you are here" chevron only means something when one of them is
      // yours; in hot-seat they all are, and the seat colours already say which.
      // It is outlined, because on the yellow seat it is otherwise the same
      // colour as the bomber it is pointing at.
      if (!hot && s === seat) {
        ctx.beginPath();
        ctx.moveTo(b.x - 7, y - 14);
        ctx.lineTo(b.x + 7, y - 14);
        ctx.lineTo(b.x, y - 5);
        ctx.closePath();
        ctx.fillStyle = ACCENT;
        ctx.fill();
        ctx.strokeStyle = INK;
        ctx.lineWidth = 1.5;
        ctx.stroke();
      }
    };

    const drawDown = (b: Bomber, s: PlayerIndex) => {
      const [sx, sy] = SPAWN_CELLS[s];
      ctx.setLineDash([6, 5]);
      // Backed for the same reason the living box is keylined.
      ctx.strokeStyle = SEAT_BACK[s];
      ctx.lineWidth = 5;
      ctx.strokeRect(sx * CELL + 9, sy * CELL + 9, CELL - 18, CELL - 18);
      ctx.strokeStyle = SEAT_COLOR[s];
      ctx.lineWidth = 3;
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
      const drawSeat = (s: PlayerIndex) => {
        const b = world.bombers[s];
        if (b.respawn > 0) drawDown(b, s);
        else drawBomber(b, s, world.tick);
      };
      // Yours goes last, so in a crowded corridor nobody is ever drawn over you.
      for (let s = 0; s < world.bombers.length; s++) if (hot || s !== seat) drawSeat(s);
      if (!hot && seat < world.bombers.length) drawSeat(seat);
      ctx.restore();

      // --- overlays ---------------------------------------------------------
      const count = world.bombers.length;
      // Hot-seat fills every seat from the first frame; nobody is being waited on.
      const missing = !hot && hud.presence.slice(0, count).some((p) => !p);
      if (missing) {
        const w = 440;
        const h = 118;
        const x = (FIELD_W - w) / 2;
        const y = HUD_H + (ARENA_H - h) / 2;
        ctx.fillStyle = "rgba(20, 19, 16, 0.55)";
        ctx.fillRect(0, HUD_H, FIELD_W, ARENA_H);
        panel(x, y, w, h);
        text(
          count > 2 ? "WAITING FOR PLAYERS" : "WAITING FOR OPPONENT",
          FIELD_W / 2,
          y + 60,
          INK,
          22,
          "center",
          "700"
        );
        text(
          count > 2
            ? `The maze opens when all ${count} seats are filled.`
            : "The maze opens when both seats are filled.",
          FIELD_W / 2,
          y + 88,
          MUTED,
          13,
          "center",
          "500"
        );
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
            ? count > 2
              ? "NOBODY LEFT"
              : "DOUBLE KNOCKOUT"
            : !hot && winner === seat
              ? "YOU WIN"
              : `${SEAT_NAME[winner]} WINS`;
        // Yellow is the one seat that cannot be read as type on a white panel,
        // so it — and only it — is set with an ink outline behind the fill.
        if (winner !== null && SEAT_COLOR[winner] === ACCENT) {
          ctx.font = `700 30px ${FONT}`;
          ctx.textAlign = "center";
          ctx.textBaseline = "alphabetic";
          ctx.lineWidth = 4;
          ctx.strokeStyle = INK;
          ctx.strokeText(title, FIELD_W / 2, y + 62);
        }
        text(title, FIELD_W / 2, y + 62, winner === null ? INK : SEAT_COLOR[winner], 30, "center", "700");
        text(
          winner === null
            ? count > 2
              ? "The last of you went up together."
              : "The same blast took you both."
            : "Three lives down — match over.",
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
        for (let s = 0; s < seats; s++) setInput({ ...held[s] }, s);
      } else {
        setInput({ ...held[0] });
      }
    };

    frame = requestAnimationFrame(draw);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
    };
  }, [worldRef, seat, setInput, hot, seats]);

  /* -------------------------------- chrome ------------------------------- */

  // Hot-seat has every bomber on this keyboard, so nobody is ever missing.
  const everyoneHere = hot || presence.slice(0, seats).every((there, s) => s === seat || there);
  const status = result.over
    ? result.winner === null
      ? seats > 2
        ? "Nobody walked out of that one — a draw."
        : "Caught in the same blast — a draw."
      : hot
        ? `The maze belongs to ${SEAT_WORD[result.winner]}.`
        : result.winner === seat
          ? "The maze is yours."
          : "You're out of lives."
    : everyoneHere
      ? seats > 2
        ? `${seats} bombers, three lives each. Mind your own fuse.`
        : "Three lives each. Mind your own fuse."
      : seats > 2
        ? "Waiting for the other seats…"
        : "Waiting for your opponent…";
  const tone = result.over ? "good" : everyoneHere ? "active" : "idle";

  const spokenScheme = (s: number) =>
    `${SEAT_WORD[s]}, ${CORNER[s]}, moves with ${CLUSTERS[s].spoken} and drops a bomb with ${CLUSTERS[s].key}`;

  return (
    <div className="flex w-full flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
        <Eyebrow>Fuse</Eyebrow>
        {/* Hot-seat splits the keyboard as many ways as there are seats, so
            every scheme is listed under its own seat's colour — nobody should
            have to guess which patch of the keyboard is theirs. */}
        {hot ? (
          <span className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-[var(--muted)]">
            {CLUSTERS.slice(0, seats).map((cluster, s) => (
              <span key={s} className="flex items-center gap-1.5 whitespace-nowrap">
                <span
                  className="px-1 py-px text-[10px] font-bold tracking-wider"
                  style={CHIP[s]}
                >
                  {SEAT_NAME[s]}
                </span>
                {cluster.hint} · {cluster.key} drops
              </span>
            ))}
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
                ? `Bomberman maze. ${seats} players on one keyboard: ${CLUSTERS.slice(0, seats)
                    .map((_, s) => spokenScheme(s))
                    .join("; ")}.`
                : `Bomberman maze. You are seat ${seat + 1}, ${SEAT_WORD[seat]} in the ${
                    CORNER[seat]
                  } corner, one of ${seats}. Move with the arrow keys or WASD and press space to drop a bomb.`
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
