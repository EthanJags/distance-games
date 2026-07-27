"use client";

import { useEffect, useRef } from "react";
import { Eyebrow, Panel, SeatMark, StatusLine } from "@/components/ui";
import type { PlayerMeta, Seat, StageProps } from "@/games/types";
import {
  BALL_R,
  BOOST_MAX,
  CAR_LENGTH,
  CAR_WIDTH,
  CENTRE_R,
  CORNER_R,
  CX,
  CY,
  FIELD_H,
  FIELD_W,
  GOAL_HALF,
  GOAL_LINE_L,
  GOAL_LINE_R,
  KICKOFF_TICKS,
  WIN_SCORE,
  formatClock,
  ticksLeft,
  type SoccerCar,
  type SoccerInput,
  type SoccerWorld,
} from "./engine";

/**
 * The pitch, drawn by hand at 60fps from `worldRef.current`. React owns only the
 * chrome around the canvas — the world changes far too often to render through
 * it.
 *
 * The markings are drawn as black rules on paper, the way a pitch is drawn on a
 * diagram rather than the way a lawn looks. The only yellow on the field is the
 * ball and the boost meters, which are the two things you are actually watching.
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

/** The boost readouts, one tucked into each end of the pitch. */
const METER = { w: 200, h: 22, y: FIELD_H - 60, inset: 26 };
/** The box in front of each goal — a marking, not a rule the engine knows about. */
const AREA_DEPTH = 100;
const AREA_HALF = GOAL_HALF + 46;

type Held = { up: boolean; down: boolean; left: boolean; right: boolean; boost: boolean };

const noKeys = (): Held => ({ up: false, down: false, left: false, right: false, boost: false });

/**
 * Which half of the keyboard a key belongs to, and what it moves. The side is
 * an index into the pair of held-key sets; in hot-seat it is also the seat.
 */
type Side = 0 | 1;
type Bind = readonly [Side, keyof Held];

/**
 * Online this browser drives one car, so it answers to both clusters and to
 * either case of the letters. Keyed by `event.key`, exactly as it always was.
 */
const SOLO_BINDS: Record<string, Bind> = {
  ArrowUp: [0, "up"],
  w: [0, "up"],
  W: [0, "up"],
  ArrowDown: [0, "down"],
  s: [0, "down"],
  S: [0, "down"],
  ArrowLeft: [0, "left"],
  a: [0, "left"],
  A: [0, "left"],
  ArrowRight: [0, "right"],
  d: [0, "right"],
  D: [0, "right"],
  Shift: [0, "boost"],
  " ": [0, "boost"],
};

/**
 * Hot-seat splits the clusters — WASD is seat 0, the arrows are seat 1 — and
 * keys on `event.code` instead. Physical position is what two hands actually
 * share, it survives a shifted letter, and it is the only way to tell the two
 * Shift keys apart, which matters here: boost is held for seconds at a time
 * alongside throttle and steer, so each hand needs a boost key under a thumb
 * or a little finger rather than across the board.
 */
const HOTSEAT_BINDS: Record<string, Bind> = {
  KeyW: [0, "up"],
  KeyS: [0, "down"],
  KeyA: [0, "left"],
  KeyD: [0, "right"],
  Space: [0, "boost"],
  ShiftLeft: [0, "boost"],
  ArrowUp: [1, "up"],
  ArrowDown: [1, "down"],
  ArrowLeft: [1, "left"],
  ArrowRight: [1, "right"],
  // Both sit under the right hand's little finger while it works the arrows;
  // Enter is not bound, because reaching it means letting go of a direction.
  ShiftRight: [1, "boost"],
  Slash: [1, "boost"],
};

function seatColor(seat: Seat): string {
  return seat === 0 ? P0 : P1;
}

function shortName(player: PlayerMeta | null, seat: Seat): string {
  const raw = player ? player.name : seat === 0 ? "Red" : "Blue";
  return raw.length > 13 ? `${raw.slice(0, 12)}…` : raw;
}

/** The playable surface: a rectangle between the goal lines, corners rounded. */
function pitchPath(): Path2D {
  const p = new Path2D();
  p.moveTo(GOAL_LINE_L + CORNER_R, 0);
  p.lineTo(GOAL_LINE_R - CORNER_R, 0);
  p.arcTo(GOAL_LINE_R, 0, GOAL_LINE_R, CORNER_R, CORNER_R);
  p.lineTo(GOAL_LINE_R, FIELD_H - CORNER_R);
  p.arcTo(GOAL_LINE_R, FIELD_H, GOAL_LINE_R - CORNER_R, FIELD_H, CORNER_R);
  p.lineTo(GOAL_LINE_L + CORNER_R, FIELD_H);
  p.arcTo(GOAL_LINE_L, FIELD_H, GOAL_LINE_L, FIELD_H - CORNER_R, CORNER_R);
  p.lineTo(GOAL_LINE_L, CORNER_R);
  p.arcTo(GOAL_LINE_L, 0, GOAL_LINE_L + CORNER_R, 0, CORNER_R);
  p.closePath();
  return p;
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
function drawCar(ctx: CanvasRenderingContext2D, car: SoccerCar, seat: Seat, mine: boolean) {
  const half = CAR_LENGTH / 2;
  const halfW = CAR_WIDTH / 2;

  ctx.save();
  ctx.translate(car.x, car.y);
  ctx.rotate(car.heading);

  // Burning boost throws a wedge out of the back. The one moving mark on a car.
  if (car.boosting) {
    ctx.fillStyle = ACCENT;
    ctx.beginPath();
    ctx.moveTo(-half - 16, 0);
    ctx.lineTo(-half + 1, -halfW + 3);
    ctx.lineTo(-half + 1, halfW - 3);
    ctx.closePath();
    ctx.fill();
  }

  ctx.fillStyle = seatColor(seat);
  ctx.fillRect(-half, -halfW, CAR_LENGTH, CAR_WIDTH);
  ctx.lineWidth = 3;
  ctx.strokeStyle = INK;
  ctx.strokeRect(-half + 1.5, -halfW + 1.5, CAR_LENGTH - 3, CAR_WIDTH - 3);

  // Nose bar: the one mark that says which way this car is pointing.
  ctx.fillStyle = PAPER;
  ctx.fillRect(half - 9, -halfW + 4, 5, CAR_WIDTH - 8);
  ctx.restore();

  if (mine) {
    // Your car wears the affordance colour so you never hunt for it.
    ctx.strokeStyle = ACCENT;
    ctx.lineWidth = 3;
    ctx.strokeRect(car.x - 23, car.y - 23, 46, 46);
    ctx.fillStyle = ACCENT;
    ctx.font = `700 16px ${SANS}`;
    ctx.textAlign = "center";
    ctx.textBaseline = "alphabetic";
    ctx.fillText("YOU", car.x, Math.min(Math.max(car.y - 30, 20), FIELD_H - 10));
  }
}

/**
 * A boost meter: the tank you spend to win a fifty-fifty.
 *
 * `tag` is the suffix on the name — "YOU" online, the seat's key cluster in
 * hot-seat, and null for a meter nobody at this keyboard is driving.
 */
function drawMeter(
  ctx: CanvasRenderingContext2D,
  x: number,
  seat: Seat,
  name: string,
  value: number,
  tag: string | null
) {
  const { w, h, y } = METER;

  // The seat tab, so the meter is unambiguously one player's without a legend.
  ctx.fillStyle = seatColor(seat);
  ctx.fillRect(x, y, 14, h);

  ctx.fillStyle = PAPER;
  ctx.fillRect(x + 14, y, w - 14, h);
  ctx.fillStyle = ACCENT;
  ctx.fillRect(x + 16, y + 2, (w - 18) * Math.max(0, Math.min(1, value / BOOST_MAX)), h - 4);

  ctx.strokeStyle = INK;
  ctx.lineWidth = 3;
  ctx.strokeRect(x + 1.5, y + 1.5, w - 3, h - 3);

  ctx.textBaseline = "alphabetic";
  ctx.textAlign = "left";
  ctx.fillStyle = tag !== null ? INK : MUTED;
  ctx.font = `600 12px ${SANS}`;
  ctx.fillText(tag !== null ? `${name.toUpperCase()} · ${tag}` : name.toUpperCase(), x, y - 7);
}

export default function SoccerStage({
  worldRef,
  seat,
  setInput,
  hotseat = false,
  net,
  players,
  presence,
  result,
}: StageProps<SoccerWorld, SoccerInput>) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  /**
   * One held-key set per side of the keyboard. Online only side 0 is ever
   * touched; hot-seat drives both. In a ref so nothing here re-renders React,
   * and so a key held across a re-bind stays held.
   */
  const keysRef = useRef<[Held, Held]>([noKeys(), noKeys()]);

  /** Props the draw loop needs, mirrored so the loop never has to restart. */
  const viewRef = useRef({ seat, hotseat, net, players, presence, result });
  useEffect(() => {
    viewRef.current = { seat, hotseat, net, players, presence, result };
  }, [seat, hotseat, net, players, presence, result]);

  const opponentPresent = presence[0] && presence[1];

  // --- keyboard ------------------------------------------------------------
  useEffect(() => {
    const held = keysRef.current;
    const binds = hotseat ? HOTSEAT_BINDS : SOLO_BINDS;

    const publish = (side: Side) => {
      const keys = held[side];
      const input: SoccerInput = {
        throttle: (keys.up ? 1 : 0) + (keys.down ? -1 : 0),
        steer: (keys.right ? 1 : 0) + (keys.left ? -1 : 0),
        boost: keys.boost,
      };
      // Online a browser only ever speaks for itself, whichever seat it holds.
      if (hotseat) setInput(input, side);
      else setInput(input);
    };

    const isTyping = (target: EventTarget | null) =>
      target instanceof HTMLElement &&
      (target.isContentEditable ||
        target.tagName === "INPUT" ||
        target.tagName === "TEXTAREA" ||
        target.tagName === "SELECT");

    const track = (event: KeyboardEvent, down: boolean): Side | null => {
      const bind = binds[hotseat ? event.code : event.key];
      if (!bind) return null;
      held[bind[0]][bind[1]] = down;
      return bind[0];
    };

    const onDown = (event: KeyboardEvent) => {
      if (isTyping(event.target) || event.metaKey || event.ctrlKey) return;
      const side = track(event, true);
      if (side === null) return;
      // Only once we know it's a driving key, so the page still scrolls otherwise.
      event.preventDefault();
      publish(side);
    };

    const onUp = (event: KeyboardEvent) => {
      const side = track(event, false);
      if (side === null) return;
      event.preventDefault();
      publish(side);
    };

    /** An unfocused tab must not leave a throttle pinned open. */
    const onBlur = () => {
      for (const side of hotseat ? ([0, 1] as const) : ([0] as const)) {
        held[side] = noKeys();
        publish(side);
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
  }, [hotseat, setInput]);

  // --- the draw loop -------------------------------------------------------
  useEffect(() => {
    const canvas = canvasRef.current;
    const host = hostRef.current;
    if (!canvas || !host) return;

    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    // The pitch never moves, so its outline is built once and reused each frame.
    const pitch = pitchPath();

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

      // --- dead ground behind the boards ------------------------------------
      ctx.fillStyle = FAINT;
      ctx.fillRect(0, 0, FIELD_W, FIELD_H);

      // --- the nets, each in the colour of the seat that defends it ----------
      for (const s of [0, 1] as const) {
        const x = s === 0 ? 0 : GOAL_LINE_R;
        ctx.fillStyle = seatColor(s);
        ctx.fillRect(x, CY - GOAL_HALF, GOAL_LINE_L, GOAL_HALF * 2);
        ctx.strokeStyle = INK;
        ctx.lineWidth = 2;
        for (let k = 1; k < 4; k++) {
          const gx = x + (GOAL_LINE_L * k) / 4;
          ctx.beginPath();
          ctx.moveTo(gx, CY - GOAL_HALF);
          ctx.lineTo(gx, CY + GOAL_HALF);
          ctx.stroke();
        }
      }

      // --- the pitch --------------------------------------------------------
      ctx.fillStyle = PAPER;
      ctx.fill(pitch);

      ctx.strokeStyle = INK;
      ctx.lineWidth = 3;

      // Halfway line and centre circle.
      ctx.setLineDash([16, 16]);
      ctx.beginPath();
      ctx.moveTo(CX, 0);
      ctx.lineTo(CX, FIELD_H);
      ctx.stroke();
      ctx.setLineDash([]);

      ctx.beginPath();
      ctx.arc(CX, CY, CENTRE_R, 0, Math.PI * 2);
      ctx.stroke();
      ctx.fillStyle = INK;
      ctx.fillRect(CX - 4, CY - 4, 8, 8);

      // The box in front of each goal.
      for (const s of [0, 1] as const) {
        const x = s === 0 ? GOAL_LINE_L : GOAL_LINE_R - AREA_DEPTH;
        ctx.strokeStyle = INK;
        ctx.lineWidth = 3;
        ctx.strokeRect(x, CY - AREA_HALF, AREA_DEPTH, AREA_HALF * 2);
      }

      // --- the boards, with the mouths cut out of them -----------------------
      ctx.strokeStyle = INK;
      ctx.lineWidth = 6;
      ctx.stroke(pitch);

      for (const s of [0, 1] as const) {
        const x = s === 0 ? GOAL_LINE_L : GOAL_LINE_R;
        // Paint the wall back out across the mouth so the goal reads as an opening.
        ctx.fillStyle = seatColor(s);
        ctx.fillRect(x - 4, CY - GOAL_HALF, 8, GOAL_HALF * 2);
        // The posts.
        ctx.fillStyle = INK;
        ctx.fillRect(x - 5, CY - GOAL_HALF - 5, 10, 10);
        ctx.fillRect(x - 5, CY + GOAL_HALF - 5, 10, 10);
      }

      // --- clock and score --------------------------------------------------
      ctx.textBaseline = "alphabetic";

      const left = ticksLeft(world);
      ctx.fillStyle = CARD;
      ctx.fillRect(CX - 62, 14, 124, 42);
      ctx.strokeStyle = INK;
      ctx.lineWidth = 3;
      ctx.strokeRect(CX - 60.5, 15.5, 121, 39);
      ctx.fillStyle = ACCENT;
      ctx.fillRect(CX - 62, 14, 124, 7);
      ctx.textAlign = "center";
      ctx.fillStyle = INK;
      ctx.font = `700 26px ${MONO}`;
      ctx.fillText(formatClock(left), CX, 48);

      ctx.font = `700 76px ${MONO}`;
      ctx.textAlign = "right";
      ctx.fillStyle = P0;
      ctx.fillText(String(world.scores[0]), CX - 30, 132);
      ctx.textAlign = "left";
      ctx.fillStyle = P1;
      ctx.fillText(String(world.scores[1]), CX + 30, 132);

      ctx.font = `600 13px ${SANS}`;
      ctx.textAlign = "center";
      ctx.fillStyle = MUTED;
      ctx.fillText(`FIRST TO ${WIN_SCORE} OR THE CLOCK`, CX, 156);

      // --- boost meters -----------------------------------------------------
      // Hot-seat has no "you", so each meter names the keys that fill it.
      const meterTag = (s: Seat) =>
        view.hotseat ? (s === 0 ? "W A S D" : "ARROWS") : s === me ? "YOU" : null;
      drawMeter(
        ctx,
        GOAL_LINE_L + METER.inset,
        0,
        shortName(view.players[0], 0),
        world.cars[0].boost,
        meterTag(0)
      );
      drawMeter(
        ctx,
        GOAL_LINE_R - METER.inset - METER.w,
        1,
        shortName(view.players[1], 1),
        world.cars[1].boost,
        meterTag(1)
      );

      // --- net status, small and out of the way -----------------------------
      // There is no wire in hot-seat, so there is nothing honest to print.
      if (!view.hotseat) {
        ctx.textAlign = "left";
        ctx.fillStyle = MUTED;
        ctx.font = `500 13px ${MONO}`;
        const rtt = view.net.rttMs !== null ? `  ${Math.round(view.net.rttMs)}ms` : "";
        ctx.fillText(`${view.net.mode}${rtt}`, GOAL_LINE_L + METER.inset, 40);
      }

      // --- cars, then the ball over them so it is never lost -----------------
      // Hot-seat marks neither: both cars are driven from this keyboard, and
      // the colours plus the meters already say which is whose.
      drawCar(ctx, world.cars[them], them, false);
      drawCar(ctx, world.cars[me], me, !view.hotseat);

      const ball = world.ball;
      ctx.fillStyle = ACCENT;
      ctx.beginPath();
      ctx.arc(ball.x, ball.y, BALL_R, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = INK;
      ctx.lineWidth = 3;
      ctx.stroke();
      if (world.lastTouch !== null) {
        // Who touched it last, which is who gets the blame for where it went.
        ctx.strokeStyle = seatColor(world.lastTouch);
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(ball.x, ball.y, BALL_R + 5, 0, Math.PI * 2);
        ctx.stroke();
      }

      // --- kick-off countdown -----------------------------------------------
      if (world.kickoffIn > 0 && opponentPresent && !view.result.over) {
        const count = Math.ceil(world.kickoffIn / (KICKOFF_TICKS / 3));
        ctx.fillStyle = ACCENT;
        ctx.fillRect(CX - 27, CY + 118, 54, 54);
        ctx.fillStyle = INK;
        ctx.font = `700 34px ${MONO}`;
        ctx.textAlign = "center";
        ctx.fillText(String(count), CX, CY + 158);

        ctx.fillStyle = MUTED;
        ctx.font = `600 13px ${SANS}`;
        ctx.fillText(
          world.lastGoal === null
            ? "KICK-OFF"
            : view.hotseat
              ? world.lastGoal === 0
                ? "RED GOAL"
                : "BLUE GOAL"
              : world.lastGoal === me
                ? "YOUR GOAL"
                : "GOAL AGAINST",
          CX,
          CY + 196
        );
      }

      // --- overlays ---------------------------------------------------------
      // Hot-seat fills both seats from the first frame, so it never waits.
      if (!view.hotseat && (!view.presence[0] || !view.presence[1])) {
        plaque(ctx, "waiting for opponent", "the pitch opens when both seats are filled");
      } else if (view.result.over) {
        const winner = view.result.winner;
        const title =
          winner === null
            ? "full time — level"
            : view.hotseat
              ? `${winner === 0 ? "red" : "blue"} takes it`
              : winner === me
                ? "you win"
                : "you lose";
        // Hot-seat has no "your" score, so it reads left to right: red then blue.
        plaque(
          ctx,
          title,
          view.hotseat
            ? `${world.scores[0]} – ${world.scores[1]}`
            : `${world.scores[me]} – ${world.scores[them]}`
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

  const status = hotseat
    ? result.over
      ? result.winner === null
        ? "Full time — nothing between them"
        : `${result.winner === 0 ? "Red" : "Blue"} takes the derby`
      : `First to ${WIN_SCORE}, or whoever leads when the clock runs out`
    : !opponentPresent
      ? "Waiting for the other seat"
      : result.over
        ? result.winner === null
          ? "Full time — nothing between you"
          : result.winner === seat
            ? "You take the derby"
            : "Your opponent takes the derby"
        : `First to ${WIN_SCORE}, or whoever leads when the clock runs out`;

  const label = hotseat
    ? `A two-car football pitch seen from above, both cars on one keyboard. The red car defends the left goal, drives with W A S D and boosts with space or left shift; the blue car defends the right goal, drives with the arrow keys and boosts with right shift or slash. First to ${WIN_SCORE} goals, or whoever leads when the clock runs out.`
    : `A two-car football pitch seen from above. You are seat ${seat + 1}, the ${
        seat === 0 ? "red car defending the left goal" : "blue car defending the right goal"
      }. Drive with the arrow keys or W A S D and hold shift or space to boost. First to ${WIN_SCORE} goals, or whoever leads when the clock runs out.`;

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
            aria-label={label}
            role="img"
            className="block h-full w-full"
            style={{ touchAction: "none" }}
          />
        </div>
      </Panel>

      {/* Hot-seat trades the flavour line for seat 1's keys: with two people at
          one keyboard, knowing which half is yours matters more. */}
      <div className="mt-3 flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        {hotseat ? (
          <>
            <Eyebrow className="flex items-center gap-2">
              <SeatMark seat={0} />W S drive · A D steer · Space or L-Shift boost
            </Eyebrow>
            <Eyebrow className="flex items-center gap-2">
              <SeatMark seat={1} />↑ ↓ drive · ← → steer · R-Shift or / boost
            </Eyebrow>
          </>
        ) : (
          <>
            <Eyebrow>↑ W drive · ↓ S reverse · ← → A D steer · Shift or Space boost</Eyebrow>
            <Eyebrow>Boost wins the fifty-fifty — the meter refills slowly</Eyebrow>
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
