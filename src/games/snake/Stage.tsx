"use client";

import { useEffect, useRef } from "react";
import { Eyebrow, Panel, StatusLine } from "@/components/ui";
import { seatColor as seatCssVar, type Seat, type StageProps } from "@/games/types";
import {
  BOARD_H,
  BOARD_W,
  BOARD_Y,
  CELL,
  COLS,
  DIRS,
  FIELD_H,
  FIELD_W,
  INTERMISSION_TICKS,
  ROUND_TICKS,
  ROWS,
  SEAT_WORDS,
  WIN_ROUNDS,
  type Dir,
  type Snake,
  type SnakeInput,
  type SnakeWorld,
} from "./engine";

/**
 * The board. Everything inside the frame is drawn by hand at 60fps from
 * `worldRef.current`; React only owns the chrome around the canvas.
 *
 * The simulation moves a whole cell at a time, seven times slower than the
 * screen refreshes, so the draw loop interpolates: the head grows into the cell
 * it's heading for and the tail retreats out of the one it's leaving, both by
 * the same fraction of the current step. Nothing here writes to the world.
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

/**
 * Four seats spend the whole palette, and two of them land on colours this
 * game had already given a job:
 *
 * - **Seat 2 is yellow**, which is the pellet. Colour alone can no longer say
 *   "food", so *shape* does: with three or more snakes a pellet stops being a
 *   square and becomes a diamond, half the size of a body segment. Nothing
 *   else on the board is turned 45°. Yellow bodies also gain an ink keyline,
 *   so the seat reads as a chain of bordered plates rather than a row of loose
 *   pellets, and the "this head is yours" ring gives up yellow entirely (see
 *   `drawSnake`) — yellow must not mean both "you" and "take me".
 * - **Seat 3 is ink**, which is the frame, the grid rules, the eye and the
 *   crash mark. So the black snake inverts its own furniture: a paper keyline
 *   round every segment keeps it from fusing with the board frame or with
 *   another black body it happens to be lying against, and its eye and crash
 *   cross are drawn in paper rather than ink — an ink eye on an ink head is
 *   simply not there.
 */
const SEAT_COLOR = [P0, P1, ACCENT, INK] as const;
const SEAT_NAME = ["RED", "BLUE", "YELLOW", "BLACK"] as const;
/** Mortar between segments, where the seat colour needs breaking up. */
const SEAT_KEYLINE: readonly (string | null)[] = [null, null, INK, PAPER];
/** The eye and the crash cross: whatever reads on top of the seat colour. */
const SEAT_MARK = [INK, INK, INK, PAPER] as const;

/** Hot-seat clusters, in seat order. See `SCHEMES`. */
const SEAT_KEYS = ["W A S D", "← ↑ → ↓", "I J K L", "T F G H"] as const;

/** Retina is worth paying for; a 3x phone buffer is not. */
const MAX_DPR = 2;
/** Gap between a body square and its cell, so segments read as links. */
const INSET = 2;
/** The round clock rule, sitting just above the board. */
const CLOCK_Y = BOARD_Y - 8;

function seatColor(seat: Seat): string {
  return SEAT_COLOR[seat] ?? SEAT_COLOR[0];
}

/**
 * Steering, one cluster per seat, keyed by `event.code` rather than
 * `event.key`: the code is the physical key, so WASD stays a square under the
 * left hand on AZERTY and Dvorak instead of scattering, and a shifted or
 * accented key still steers.
 *
 * Online only the first two clusters are read and both drive this browser's own
 * seat, exactly as they always have. In hot-seat each cluster is a different
 * player: red on WASD, blue on the arrows, yellow on IJKL, black on TFGH —
 * three of the four are a right-hand square, and TFGH is the left-hand one that
 * doesn't collide with WASD.
 */
const SCHEMES: readonly Readonly<Record<string, Dir>>[] = [
  { KeyD: 0, KeyS: 1, KeyA: 2, KeyW: 3 },
  { ArrowRight: 0, ArrowDown: 1, ArrowLeft: 2, ArrowUp: 3 },
  { KeyL: 0, KeyK: 1, KeyJ: 2, KeyI: 3 },
  { KeyH: 0, KeyG: 1, KeyF: 2, KeyT: 3 },
];

export default function SnakeStage({
  worldRef,
  seat,
  setInput,
  hotseat,
  net,
  players,
  presence,
  playerCount,
  result,
}: StageProps<SnakeWorld, SnakeInput>) {
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const hot = hotseat === true;
  const count = Math.max(2, Math.min(SCHEMES.length, playerCount));

  /**
   * Presses waiting to be published, one buffer per seat. One goes out per seat
   * per frame, so two turns tapped inside the same frame still land on two
   * different ticks — which is what lets the engine buffer them instead of
   * seeing only the last one.
   *
   * They are indexed by seat rather than shared because in hot-seat every
   * player types into this same window: a double-tap by red must not consume
   * the turn yellow asked for, and no seat may inherit another's last press.
   */
  const queuesRef = useRef<Dir[][]>(SCHEMES.map(() => []));
  const sentRef = useRef<(Dir | null)[]>(SCHEMES.map(() => null));

  /** Chrome the draw loop needs, mirrored so the loop never has to restart. */
  const hudRef = useRef({ seat, net, players, presence, result });
  useEffect(() => {
    hudRef.current = { seat, net, players, presence, result };
  });

  const everyoneHere = presence.slice(0, count).every(Boolean);

  /* ------------------------------- input -------------------------------- */

  useEffect(() => {
    const isTyping = (target: EventTarget | null) =>
      target instanceof HTMLElement &&
      (target.isContentEditable ||
        target.tagName === "INPUT" ||
        target.tagName === "TEXTAREA" ||
        target.tagName === "SELECT");

    const onKeyDown = (event: KeyboardEvent) => {
      if (isTyping(event.target)) return;
      if (event.metaKey || event.ctrlKey || event.altKey) return;

      // Online every steering key speaks for this browser's own seat. In
      // hot-seat the cluster the press came from is what says who asked.
      let asker: Seat = seat;
      let dir: Dir | undefined;
      if (hot) {
        for (let s = 0; s < count; s++) {
          const d = SCHEMES[s][event.code];
          if (d !== undefined) {
            asker = s;
            dir = d;
            break;
          }
        }
      } else {
        dir = SCHEMES[0][event.code] ?? SCHEMES[1][event.code];
      }
      if (dir === undefined) return;
      // Only once we know it's a steering key, so the page still scrolls otherwise.
      event.preventDefault();
      if (event.repeat) return;

      const queue = queuesRef.current[asker];
      const last = queue.length > 0 ? queue[queue.length - 1] : sentRef.current[asker];
      if (dir === last) return;
      // Three is already more than the engine will buffer; the rest is mashing.
      if (queue.length >= 3) return;
      queue.push(dir);
    };

    window.addEventListener("keydown", onKeyDown, { passive: false });
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [count, hot, seat]);

  /* ------------------------------ draw loop ----------------------------- */

  useEffect(() => {
    const canvas = canvasRef.current;
    const wrap = wrapRef.current;
    if (!canvas || !wrap) return;

    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    let cssW = wrap.clientWidth;
    let cssH = wrap.clientHeight;
    let dpr = 0;
    let dirty = true;

    const observer = new ResizeObserver((entries) => {
      const box = entries[0]?.contentRect;
      if (!box) return;
      cssW = box.width;
      cssH = box.height;
      dirty = true;
    });
    observer.observe(wrap);

    let frame = 0;
    /** The round each seat's published input belongs to. See the reset in `draw`. */
    const inputRound: number[] = SCHEMES.map(() => -1);
    /** Seats this browser speaks for: its own online, all of them on one keyboard. */
    const driven: readonly Seat[] = hot ? Array.from({ length: count }, (_, s) => s) : [seat];
    /** Online the seat is implicit; in hot-seat every publish must name one. */
    const publish = (input: SnakeInput, s: Seat) => {
      if (hot) setInput(input, s);
      else setInput(input);
    };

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

    /** A centred card, square-cornered and ruled, with the yellow "look here" bar. */
    const plaque = (title: string, sub: string | null, color: string) => {
      const w = 520;
      const h = sub === null ? 108 : 150;
      const x = (FIELD_W - w) / 2;
      const y = BOARD_Y + (BOARD_H - h) / 2;

      ctx.fillStyle = "rgba(20, 19, 16, 0.55)";
      ctx.fillRect(0, BOARD_Y, BOARD_W, BOARD_H);

      ctx.fillStyle = CARD;
      ctx.fillRect(x, y, w, h);
      ctx.lineWidth = 4;
      ctx.strokeStyle = INK;
      ctx.strokeRect(x + 2, y + 2, w - 4, h - 4);
      ctx.fillStyle = ACCENT;
      ctx.fillRect(x, y, w, 10);

      text(title, FIELD_W / 2, y + (sub === null ? 74 : 80), color, 36, "center", "700");
      if (sub !== null) text(sub, FIELD_W / 2, y + 118, MUTED, 19, "center", "500");
    };

    /**
     * One snake, interpolated. `alpha` is how far through the current grid step
     * we are: the head leads into the next cell by that much, and the tail —
     * unless a pellet is still being paid out — vacates its cell by the same.
     *
     * `scenery` is a wreck left on a live board, which only happens with three
     * or more snakes: it is still solid, still lethal, but it is no longer a
     * player. So it drains to grey — dark enough to read as a wall from across
     * the board, since running into one is fatal — and keeps a keyline of whose
     * it was. When the round ends every corpse comes back to full colour,
     * because then it is evidence rather than furniture.
     */
    const drawSnake = (
      s: Snake,
      idx: Seat,
      alpha: number,
      mine: boolean,
      eating: boolean,
      scenery: boolean
    ) => {
      const color = scenery ? MUTED : seatColor(idx);
      const keyline = scenery ? seatColor(idx) : SEAT_KEYLINE[idx];
      const mark = scenery ? PAPER : SEAT_MARK[idx];
      const n = s.body.length;

      for (let i = n - 1; i >= 0; i--) {
        const c = s.body[i];
        let x = c.x * CELL + INSET;
        let y = BOARD_Y + c.y * CELL + INSET;
        let w = CELL - INSET * 2;
        let h = CELL - INSET * 2;

        // The tail slides out of its cell toward the segment ahead of it —
        // unless a pellet is still being paid out, or is about to be, in which
        // case this step keeps it.
        if (i === n - 1 && n > 1 && s.grow === 0 && !eating && alpha > 0 && s.alive) {
          const ahead = s.body[i - 1];
          const dx = ahead.x - c.x;
          const dy = ahead.y - c.y;
          const cut = alpha * CELL;
          if (dx > 0) {
            x += cut;
            w -= cut;
          } else if (dx < 0) {
            w -= cut;
          } else if (dy > 0) {
            y += cut;
            h -= cut;
          } else if (dy < 0) {
            h -= cut;
          }
          if (w <= 0 || h <= 0) continue;
        }

        ctx.fillStyle = color;
        ctx.fillRect(x, y, w, h);
        if (keyline !== null) {
          ctx.strokeStyle = keyline;
          ctx.lineWidth = 1.5;
          ctx.strokeRect(x + 0.75, y + 0.75, w - 1.5, h - 1.5);
        }
      }

      const head = s.body[0];
      const hx = head.x * CELL;
      const hy = BOARD_Y + head.y * CELL;

      // The head leads into the cell it's travelling toward.
      if (s.alive && alpha > 0) {
        const d = DIRS[s.dir];
        const lead = alpha * CELL;
        ctx.fillStyle = color;
        ctx.fillRect(
          hx + INSET + (d.x > 0 ? CELL - INSET * 2 : d.x < 0 ? -lead : 0),
          hy + INSET + (d.y > 0 ? CELL - INSET * 2 : d.y < 0 ? -lead : 0),
          d.x !== 0 ? lead : CELL - INSET * 2,
          d.y !== 0 ? lead : CELL - INSET * 2
        );
      }

      // The eye is a block set toward the direction of travel; it's the only
      // mark that tells you which end is which at a glance. It rides the
      // interpolated head so the two never separate.
      const d = DIRS[s.dir];
      const ride = s.alive ? alpha * CELL : 0;
      ctx.fillStyle = mark;
      ctx.fillRect(
        hx + CELL / 2 - 4 + d.x * (6 + ride),
        hy + CELL / 2 - 4 + d.y * (6 + ride),
        8,
        8
      );

      if (!s.alive) {
        // A crashed snake is struck through, so the round reads instantly.
        ctx.strokeStyle = mark;
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.moveTo(hx + 5, hy + 5);
        ctx.lineTo(hx + CELL - 5, hy + CELL - 5);
        ctx.moveTo(hx + CELL - 5, hy + 5);
        ctx.lineTo(hx + 5, hy + CELL - 5);
        ctx.stroke();
      } else if (mine) {
        const rx = hx - 3.5 + d.x * ride;
        const ry = hy - 3.5 + d.y * ride;
        if (count === 2) {
          // A duel has yellow to spare, and it is the loudest thing on paper.
          ctx.strokeStyle = ACCENT;
          ctx.lineWidth = 3;
          ctx.strokeRect(rx, ry, CELL + 7, CELL + 7);
        } else {
          // With a yellow snake in the match, yellow can only mean "pellet".
          // A white ring bedded in ink reads on all four seat colours and on
          // the paper between them, and nothing else on the board is white.
          ctx.strokeStyle = INK;
          ctx.lineWidth = 5;
          ctx.strokeRect(rx, ry, CELL + 7, CELL + 7);
          ctx.strokeStyle = CARD;
          ctx.lineWidth = 2;
          ctx.strokeRect(rx, ry, CELL + 7, CELL + 7);
        }
      }
    };

    /** A column's round pips, centred: a square per round needed, filled as won. */
    const pips = (world: SnakeWorld, s: Seat, cx: number, y: number) => {
      const size = 12;
      const gap = 4;
      const x = cx - (WIN_ROUNDS * size + (WIN_ROUNDS - 1) * gap) / 2;
      for (let i = 0; i < WIN_ROUNDS; i++) {
        const px = x + i * (size + gap);
        if (i < world.scores[s]) {
          ctx.fillStyle = seatColor(s);
          ctx.fillRect(px, y, size, size);
        } else {
          ctx.strokeStyle = FAINT;
          ctx.lineWidth = 2;
          ctx.strokeRect(px + 1, y + 1, size - 2, size - 2);
        }
      }
    };

    /**
     * The duel's HUD is a plate at each end of the band. Three and four seats
     * don't fit that way, so they get equal columns instead, each headed by a
     * colour chip — the seat name can't be set in its own colour when one seat
     * is yellow on white and another is the same ink as every other label.
     */
    const drawHud = (world: SnakeWorld) => {
      const hud = hudRef.current;
      const me = hud.seat;
      const seats = world.snakes.length;

      if (seats === 2) {
        for (const s of [0, 1] as const) {
          const right = s === 1;
          const edge = right ? FIELD_W - 20 : 20;
          const meta = hud.players[s];
          const who = meta ? meta.name.slice(0, 14) : "open seat";
          // "(you)" is a lie when both players are sitting at this keyboard.
          const label = `${SEAT_NAME[s]} · ${who}${!hot && s === me ? " (you)" : ""}`;
          text(label.toUpperCase(), edge, 24, INK, 11, right ? "right" : "left");

          // Round pips: one square per round needed, filled as they're won.
          // They run in from each end, so the first won is the outermost.
          for (let i = 0; i < WIN_ROUNDS; i++) {
            const x = right ? FIELD_W - 20 - 14 - i * 20 : 20 + i * 20;
            if (i < world.scores[s]) {
              ctx.fillStyle = seatColor(s);
              ctx.fillRect(x, 32, 14, 14);
            } else {
              ctx.strokeStyle = FAINT;
              ctx.lineWidth = 2;
              ctx.strokeRect(x + 1, 33, 12, 12);
            }
          }
        }

        text(
          `ROUND ${world.round} · FIRST TO ${WIN_ROUNDS}`,
          FIELD_W / 2,
          24,
          INK,
          12,
          "center",
          "700"
        );
        // Hot-seat has no wire, so there is no honest number to print here.
        if (!hot) {
          const rtt = hud.net.rttMs === null ? "" : ` · ${Math.round(hud.net.rttMs)} ms`;
          text(`${hud.net.mode}${rtt}`, FIELD_W / 2, 42, MUTED, 11, "center", "500", MONO);
        }
      } else {
        const colW = FIELD_W / seats;
        for (let s = 0; s < seats; s++) {
          const cx = colW * (s + 0.5);
          const meta = hud.players[s];
          const who = meta ? meta.name.slice(0, 10) : "open seat";
          const label = `${SEAT_NAME[s]} · ${who}${!hot && s === me ? " (you)" : ""}`.toUpperCase();

          // Chip plus label, centred as one group.
          ctx.font = `600 11px ${SANS}`;
          const w = ctx.measureText(label).width;
          const left = cx - (w + 16) / 2;
          ctx.fillStyle = seatColor(s);
          ctx.fillRect(left, 10, 10, 10);
          ctx.strokeStyle = INK;
          ctx.lineWidth = 1;
          ctx.strokeRect(left + 0.5, 10.5, 9, 9);
          text(label, left + 16, 19, world.snakes[s].alive ? INK : MUTED, 11);

          pips(world, s, cx, 26);
        }

        const rtt = hud.net.rttMs === null ? "" : ` · ${Math.round(hud.net.rttMs)} ms`;
        const wire = hot ? "" : ` · ${hud.net.mode}${rtt}`;
        text(
          `ROUND ${world.round} · FIRST TO ${WIN_ROUNDS}${wire}`,
          FIELD_W / 2,
          49,
          MUTED,
          11,
          "center",
          "600"
        );
      }

      // The round clock: a rule that runs out. Ticks, never wall-clock.
      const left = Math.max(0, 1 - world.roundTick / ROUND_TICKS);
      ctx.fillStyle = FAINT;
      ctx.fillRect(0, CLOCK_Y, BOARD_W, 4);
      ctx.fillStyle = INK;
      ctx.fillRect(0, CLOCK_Y, BOARD_W * left, 4);
    };

    const draw = () => {
      frame = requestAnimationFrame(draw);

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
      const seats = world.snakes.length;

      // --- input -------------------------------------------------------------
      // A fresh round respawns the snake facing a fixed direction, so the
      // direction still published from the last round is withdrawn rather than
      // left to read as a turn the instant the board opens. Every seat this
      // browser drives carries its own stamp, its own buffer and its own last
      // published turn, so one player's presses never touch another's.
      for (const s of driven) {
        const queue = queuesRef.current[s];
        if (world.round !== inputRound[s]) {
          inputRound[s] = world.round;
          queue.length = 0;
          sentRef.current[s] = null;
          publish({ dir: null, round: world.round }, s);
        } else if (queue.length > 0) {
          // One buffered turn per frame, so two taps inside a frame still reach
          // the engine on two different ticks and both get queued.
          const dir = queue.shift() as Dir;
          if (dir !== sentRef.current[s]) {
            sentRef.current[s] = dir;
            publish({ dir, round: world.round }, s);
          }
        }
      }

      const scale = Math.min(cssW / FIELD_W, cssH / FIELD_H);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.fillStyle = CARD;
      ctx.fillRect(0, 0, cssW, cssH);
      ctx.translate((cssW - FIELD_W * scale) / 2, (cssH - FIELD_H * scale) / 2);
      ctx.scale(scale, scale);

      drawHud(world);

      // --- board ------------------------------------------------------------
      ctx.fillStyle = PAPER;
      ctx.fillRect(0, BOARD_Y, BOARD_W, BOARD_H);

      ctx.strokeStyle = FAINT;
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (let c = 1; c < COLS; c++) {
        ctx.moveTo(c * CELL + 0.5, BOARD_Y);
        ctx.lineTo(c * CELL + 0.5, BOARD_Y + BOARD_H);
      }
      for (let r = 1; r < ROWS; r++) {
        ctx.moveTo(0, BOARD_Y + r * CELL + 0.5);
        ctx.lineTo(BOARD_W, BOARD_Y + r * CELL + 0.5);
      }
      ctx.stroke();

      // Everything below is clipped to the board, so a head leading into a wall
      // on its last step can't paint over the frame.
      ctx.save();
      ctx.beginPath();
      ctx.rect(0, BOARD_Y, BOARD_W, BOARD_H);
      ctx.clip();

      // --- pellets ----------------------------------------------------------
      // In a duel yellow is never a player, so a yellow square can only mean
      // "take me". Seat 2 is yellow, so from three seats up the pellet keeps
      // the colour but changes shape: a diamond, half a cell, is the one thing
      // on the board that is not a square.
      const diamond = seats > 2;
      for (const p of world.pellets) {
        const x = p.x * CELL;
        const y = BOARD_Y + p.y * CELL;
        if (diamond) {
          const cx = x + CELL / 2;
          const cy = y + CELL / 2;
          const r = CELL / 2 - 5;
          ctx.beginPath();
          ctx.moveTo(cx, cy - r);
          ctx.lineTo(cx + r, cy);
          ctx.lineTo(cx, cy + r);
          ctx.lineTo(cx - r, cy);
          ctx.closePath();
          ctx.fillStyle = ACCENT;
          ctx.fill();
          ctx.strokeStyle = INK;
          ctx.lineWidth = 2;
          ctx.stroke();
        } else {
          ctx.fillStyle = ACCENT;
          ctx.fillRect(x + 6, y + 6, CELL - 12, CELL - 12);
          ctx.strokeStyle = INK;
          ctx.lineWidth = 2;
          ctx.strokeRect(x + 5, y + 5, CELL - 10, CELL - 10);
        }
      }

      // --- snakes -----------------------------------------------------------
      const alpha =
        world.intermission > 0 || world.over
          ? 0
          : Math.min(1, Math.max(0, (world.stepEvery - world.stepIn) / world.stepEvery));
      /** True when this snake's next cell holds a pellet, so its tail holds. */
      const eating = (s: Snake) => {
        const d = DIRS[s.dir];
        const nx = s.body[0].x + d.x;
        const ny = s.body[0].y + d.y;
        return world.pellets.some((p) => p.x === nx && p.y === ny);
      };
      /** A wreck on a board that is still being played is scenery, not a player. */
      const live = world.intermission === 0 && !world.over;

      // Everyone else is drawn first so your own head is never underneath
      // another's. In hot-seat no head is ringed: marking seat 0's as "yours"
      // would be wrong for everyone else at the keyboard.
      for (let s = 0; s < seats; s++) {
        if (s === me) continue;
        const other = world.snakes[s];
        drawSnake(other, s, alpha, false, eating(other), live && !other.alive);
      }
      const mineSnake = world.snakes[me];
      if (mineSnake) {
        drawSnake(mineSnake, me, alpha, !hot, eating(mineSnake), live && !mineSnake.alive);
      }

      ctx.restore();

      // --- overlays ---------------------------------------------------------
      // Hot-seat has every seat filled from the first frame, so there is never
      // anyone to wait for. Everything else is named by colour rather than
      // "you" as soon as there is more than one opponent to name.
      // A duel reads its score from the viewer's side; a royale can't, so it
      // lists every seat in seat order and lets the HUD chips do the pointing.
      const scoreLine =
        seats === 2
          ? `${world.scores[me]} – ${world.scores[me === 0 ? 1 : 0]}`
          : world.scores.slice(0, seats).join(" – ");
      const waiting = !hot && !hud.presence.slice(0, seats).every(Boolean);
      /** Nobody at a four-seat table is "your opponent"; name the colour. */
      const took = (who: Seat, what: string) => `${SEAT_WORDS[who]} takes the ${what}`;

      if (waiting) {
        plaque(
          seats > 2 ? "waiting for players" : "waiting for opponent",
          seats > 2
            ? "the board opens when every seat is filled"
            : "the board opens when both seats are filled",
          INK
        );
      } else if (world.over || hud.result.over) {
        // The world knows first; the server's result is the backstop.
        const winner: Seat | null = world.over
          ? world.winner
          : hud.result.over
            ? hud.result.winner
            : null;
        plaque(
          winner === null
            ? "match drawn"
            : seats === 2 && !hot
              ? winner === me
                ? "you win"
                : "you lose"
              : took(winner, "match"),
          scoreLine,
          winner === null ? INK : seatColor(winner)
        );
      } else if (world.intermission > 0) {
        const w = world.lastRoundWinner;
        plaque(
          w === null
            ? seats > 2
              ? "no survivors"
              : "head-on"
            : seats === 2 && !hot
              ? w === me
                ? "round won"
                : "round lost"
              : took(w, "round"),
          `next round in ${Math.ceil(world.intermission / 60)}…  ·  ${scoreLine}`,
          w === null ? INK : seatColor(w)
        );
      }

      // --- frame, drawn last so nothing bleeds over the rule -----------------
      ctx.strokeStyle = INK;
      ctx.lineWidth = 4;
      ctx.strokeRect(2, BOARD_Y + 2, BOARD_W - 4, BOARD_H - 4);
    };

    frame = requestAnimationFrame(draw);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
    };
  }, [count, hot, seat, setInput, worldRef]);

  /* -------------------------------- chrome ------------------------------- */

  const status = !everyoneHere
    ? count > 2
      ? "Waiting for the other seats"
      : "Waiting for the other seat"
    : result.over
      ? result.winner === null
        ? "Match drawn"
        : hot || count > 2
          ? `${SEAT_NAME[result.winner]} takes the match`
          : result.winner === seat
            ? "You take the match"
            : "Your opponent takes the match"
      : `First to ${WIN_ROUNDS} rounds`;

  return (
    <div className="mx-auto w-full max-w-[56rem]">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
        <Eyebrow>Snake</Eyebrow>
        {/* Hot-seat splits the keyboard, so every cluster is named beside its
            own seat's colour chip — a chip rather than coloured text because
            yellow on white and black on black both stop being readable. */}
        {hot ? (
          <span className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-[var(--muted)]">
            {Array.from({ length: count }, (_, s) => (
              <span key={s} className="flex items-center gap-1.5">
                <span
                  aria-hidden
                  className="inline-block h-2.5 w-2.5 border border-[var(--ink)]"
                  style={{ backgroundColor: seatCssVar(s) }}
                />
                <span className="font-semibold text-[var(--ink)]">{SEAT_NAME[s]}</span>
                <span>{SEAT_KEYS[s]}</span>
              </span>
            ))}
            <span>{count > 2 ? "nobody" : "neither"} can turn back on itself</span>
          </span>
        ) : (
          <span className="text-xs text-[var(--muted)]">
            ← ↑ → ↓ or W A S D to steer · you can&apos;t turn back on yourself
          </span>
        )}
      </div>

      <Panel className="block-shadow p-2 sm:p-3">
        <div
          ref={wrapRef}
          className="frame-sunken relative w-full"
          style={{ aspectRatio: `${FIELD_W} / ${FIELD_H}`, backgroundColor: FAINT }}
        >
          <canvas
            ref={canvasRef}
            aria-label={
              hot
                ? `Snake board, ${COLS} by ${ROWS} cells. ${count} players on one keyboard: ${Array.from(
                    { length: count },
                    (_, s) => `${SEAT_WORDS[s]} steers with ${SEAT_KEYS[s]}`
                  ).join(", ")}.`
                : `Snake board, ${COLS} by ${ROWS} cells. You are seat ${seat + 1}, ${
                    SEAT_WORDS[seat] ?? "red"
                  }. Steer with the arrow keys.`
            }
            role="img"
            className="block h-full w-full select-none"
            style={{ touchAction: "none" }}
          />
        </div>
      </Panel>

      <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
        <Eyebrow>{count > 2 ? "Eat the yellow diamonds, grow longer" : "Eat the yellow, grow longer"}</Eyebrow>
        <Eyebrow>
          A round runs {ROUND_TICKS / 60}s · {INTERMISSION_TICKS / 60}s between rounds
        </Eyebrow>
      </div>

      <div className="mt-2">
        <StatusLine tone={result.over ? "good" : everyoneHere ? "idle" : "active"}>
          {status}
        </StatusLine>
      </div>
    </div>
  );
}
