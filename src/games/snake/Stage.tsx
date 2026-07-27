"use client";

import { useEffect, useRef } from "react";
import { Eyebrow, Panel, StatusLine } from "@/components/ui";
import type { Seat, StageProps } from "@/games/types";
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

const SEAT_COLOR = [P0, P1] as const;
const SEAT_NAME = ["RED", "BLUE"] as const;
/** The plaques are set in lower case, so the seat needs a lower-case name too. */
const SEAT_WORD = ["red", "blue"] as const;

/** Retina is worth paying for; a 3x phone buffer is not. */
const MAX_DPR = 2;
/** Gap between a body square and its cell, so segments read as links. */
const INSET = 2;
/** The round clock rule, sitting just above the board. */
const CLOCK_Y = BOARD_Y - 8;

function seatColor(seat: Seat): string {
  return SEAT_COLOR[seat];
}

/**
 * The two clusters are read separately because hot-seat splits them. Online
 * both steer the one local snake, exactly as they always have; on a shared
 * keyboard WASD is seat 0's half and the arrows are seat 1's.
 */
function wasdToDir(code: string): Dir | null {
  switch (code) {
    case "KeyD":
      return 0;
    case "KeyS":
      return 1;
    case "KeyA":
      return 2;
    case "KeyW":
      return 3;
    default:
      return null;
  }
}

function arrowToDir(code: string): Dir | null {
  switch (code) {
    case "ArrowRight":
      return 0;
    case "ArrowDown":
      return 1;
    case "ArrowLeft":
      return 2;
    case "ArrowUp":
      return 3;
    default:
      return null;
  }
}

export default function SnakeStage({
  worldRef,
  seat,
  setInput,
  hotseat,
  net,
  players,
  presence,
  result,
}: StageProps<SnakeWorld, SnakeInput>) {
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const hot = hotseat === true;

  /**
   * Presses waiting to be published, one buffer per seat. One goes out per seat
   * per frame, so two turns tapped inside the same frame still land on two
   * different ticks — which is what lets the engine buffer them instead of
   * seeing only the last one.
   *
   * They are indexed by seat rather than shared because in hot-seat both
   * players type into this same window: a double-tap by red must not consume
   * the turn blue asked for, and neither may inherit the other's last press.
   */
  const queuesRef = useRef<[Dir[], Dir[]]>([[], []]);
  const sentRef = useRef<[Dir | null, Dir | null]>([null, null]);

  /** Chrome the draw loop needs, mirrored so the loop never has to restart. */
  const hudRef = useRef({ seat, net, players, presence, result });
  useEffect(() => {
    hudRef.current = { seat, net, players, presence, result };
  });

  const opponentHere = presence[0] && presence[1];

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
      const wasd = wasdToDir(event.code);
      const arrow = arrowToDir(event.code);
      const dir = wasd ?? arrow;
      if (dir === null) return;
      // Only once we know it's a steering key, so the page still scrolls otherwise.
      event.preventDefault();
      if (event.repeat) return;

      // Online every steering key speaks for this browser's own seat. In
      // hot-seat the cluster the press came from is what says who asked.
      const asker: Seat = hot ? (wasd === null ? 1 : 0) : seat;
      const queue = queuesRef.current[asker];
      const last = queue.length > 0 ? queue[queue.length - 1] : sentRef.current[asker];
      if (dir === last) return;
      // Three is already more than the engine will buffer; the rest is mashing.
      if (queue.length >= 3) return;
      queue.push(dir);
    };

    window.addEventListener("keydown", onKeyDown, { passive: false });
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [hot, seat]);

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
    const inputRound: [number, number] = [-1, -1];
    /** Seats this browser speaks for: its own online, both on one keyboard. */
    const driven: readonly Seat[] = hot ? [0, 1] : [seat];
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
     */
    const drawSnake = (s: Snake, idx: Seat, alpha: number, mine: boolean, eating: boolean) => {
      const color = seatColor(idx);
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

      // The eye is a black block set toward the direction of travel; it's the
      // only mark that tells you which end is which at a glance. It rides the
      // interpolated head so the two never separate.
      const d = DIRS[s.dir];
      const ride = s.alive ? alpha * CELL : 0;
      ctx.fillStyle = INK;
      ctx.fillRect(
        hx + CELL / 2 - 4 + d.x * (6 + ride),
        hy + CELL / 2 - 4 + d.y * (6 + ride),
        8,
        8
      );

      if (!s.alive) {
        // A crashed snake is struck through, so the intermission reads instantly.
        ctx.strokeStyle = INK;
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.moveTo(hx + 5, hy + 5);
        ctx.lineTo(hx + CELL - 5, hy + CELL - 5);
        ctx.moveTo(hx + CELL - 5, hy + 5);
        ctx.lineTo(hx + 5, hy + CELL - 5);
        ctx.stroke();
      } else if (mine) {
        // Your head wears the affordance colour so you never hunt for it.
        ctx.strokeStyle = ACCENT;
        ctx.lineWidth = 3;
        ctx.strokeRect(hx - 3.5 + d.x * ride, hy - 3.5 + d.y * ride, CELL + 7, CELL + 7);
      }
    };

    const drawHud = (world: SnakeWorld) => {
      const hud = hudRef.current;
      const me = hud.seat;

      for (const s of [0, 1] as const) {
        const right = s === 1;
        const edge = right ? FIELD_W - 20 : 20;
        const meta = hud.players[s];
        const who = meta ? meta.name.slice(0, 14) : "open seat";
        // "(you)" is a lie when both players are sitting at this keyboard.
        const label = `${SEAT_NAME[s]} · ${who}${!hot && s === me ? " (you)" : ""}`;
        text(label.toUpperCase(), edge, 24, INK, 11, right ? "right" : "left");

        // Round pips: one square per round needed, filled as they're won.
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

      text(`ROUND ${world.round} · FIRST TO ${WIN_ROUNDS}`, FIELD_W / 2, 24, INK, 12, "center", "700");
      // Hot-seat has no wire, so there is no honest number to print here.
      if (!hot) {
        const rtt = hud.net.rttMs === null ? "" : ` · ${Math.round(hud.net.rttMs)} ms`;
        text(`${hud.net.mode}${rtt}`, FIELD_W / 2, 42, MUTED, 11, "center", "500", MONO);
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
      const them: Seat = me === 0 ? 1 : 0;

      // --- input -------------------------------------------------------------
      // A fresh round respawns the snake facing a fixed direction, so the
      // direction still published from the last round is withdrawn rather than
      // left to read as a turn the instant the board opens. Every seat this
      // browser drives carries its own stamp, its own buffer and its own last
      // published turn, so one player's presses never touch the other's.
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

      // --- pellets. Yellow is never a player, so it can only mean "take me". --
      for (const p of world.pellets) {
        const x = p.x * CELL;
        const y = BOARD_Y + p.y * CELL;
        ctx.fillStyle = ACCENT;
        ctx.fillRect(x + 6, y + 6, CELL - 12, CELL - 12);
        ctx.strokeStyle = INK;
        ctx.lineWidth = 2;
        ctx.strokeRect(x + 5, y + 5, CELL - 10, CELL - 10);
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

      // The opponent is drawn first so your own head is never underneath theirs.
      // In hot-seat neither head is ringed: marking only seat 0's as "yours"
      // would be wrong for the player sitting on the other half of the keyboard.
      drawSnake(world.snakes[them], them, alpha, false, eating(world.snakes[them]));
      drawSnake(world.snakes[me], me, alpha, !hot, eating(world.snakes[me]));

      ctx.restore();

      // --- overlays ---------------------------------------------------------
      // Hot-seat has both seats filled from the first frame, so there is never
      // anyone to wait for. Everything else is named by colour rather than
      // "you", since both players are reading the same screen.
      if (!hot && (!hud.presence[0] || !hud.presence[1])) {
        plaque("waiting for opponent", "the board opens when both seats are filled", INK);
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
            : hot
              ? `${SEAT_WORD[winner]} takes the match`
              : winner === me
                ? "you win"
                : "you lose",
          `${world.scores[me]} – ${world.scores[them]}`,
          winner === null ? INK : seatColor(winner)
        );
      } else if (world.intermission > 0) {
        const w = world.lastRoundWinner;
        plaque(
          w === null ? "head-on" : hot ? `${SEAT_WORD[w]} takes the round` : w === me ? "round won" : "round lost",
          `next round in ${Math.ceil(world.intermission / 60)}…  ·  ${world.scores[me]} – ${world.scores[them]}`,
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
  }, [hot, seat, setInput, worldRef]);

  /* -------------------------------- chrome ------------------------------- */

  const status = !opponentHere
    ? "Waiting for the other seat"
    : result.over
      ? result.winner === null
        ? "Match drawn"
        : hot
          ? `${SEAT_NAME[result.winner]} takes the match`
          : result.winner === seat
            ? "You take the match"
            : "Your opponent takes the match"
      : `First to ${WIN_ROUNDS} rounds`;

  return (
    <div className="mx-auto w-full max-w-[56rem]">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
        <Eyebrow>Snake Duel</Eyebrow>
        {/* Hot-seat splits the keyboard, so each half is named in its own
            seat's colour — nobody should have to guess which end is theirs. */}
        {hot ? (
          <span className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-[var(--muted)]">
            <span>
              <span className="font-semibold text-[var(--p0)]">RED</span> W A S D
            </span>
            <span>
              <span className="font-semibold text-[var(--p1)]">BLUE</span> ← ↑ → ↓
            </span>
            <span>neither can turn back on itself</span>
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
                ? `Snake board, ${COLS} by ${ROWS} cells. Two players on one keyboard: red steers with W, A, S and D, blue steers with the arrow keys.`
                : `Snake board, ${COLS} by ${ROWS} cells. You are seat ${seat + 1}, ${
                    seat === 0 ? "red" : "blue"
                  }. Steer with the arrow keys.`
            }
            role="img"
            className="block h-full w-full select-none"
            style={{ touchAction: "none" }}
          />
        </div>
      </Panel>

      <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
        <Eyebrow>Eat the yellow, grow longer</Eyebrow>
        <Eyebrow>
          A round runs {ROUND_TICKS / 60}s · {INTERMISSION_TICKS / 60}s between rounds
        </Eyebrow>
      </div>

      <div className="mt-2">
        <StatusLine tone={result.over ? "good" : opponentHere ? "idle" : "active"}>
          {status}
        </StatusLine>
      </div>
    </div>
  );
}
