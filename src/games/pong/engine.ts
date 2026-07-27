import type { GameResult, RealtimeGameDef, Seat } from "@/games/types";

/**
 * Pong — the reference realtime game.
 *
 * Everything here is pure: no `Math.random`, no clock, no mutation of the world
 * it was handed. Both peers run this same `step` sixty times a second on their
 * own machine, so any disagreement — a stray random, a wall-clock read — shows
 * up as the two screens slowly telling different stories.
 *
 * The one piece of chance in the game (the serve angle) comes from an xorshift
 * threaded through the world and seeded by the server, so both peers roll the
 * same number in the same tick.
 */

/* ---- field ------------------------------------------------------------- */

export const FIELD_W = 900;
export const FIELD_H = 560;

export const PADDLE_W = 14;
export const PADDLE_H = 96;
/** Distance from the wall to the paddle's outer edge. */
export const PADDLE_INSET = 30;
export const BALL_R = 9;

export const WIN_SCORE = 7;
/** ~1 second at 60fps. Counted in ticks — never in wall-clock. */
export const SERVE_TICKS = 60;

const BALL_SPEED_START = 400;
const BALL_SPEED_STEP = 26;
const BALL_SPEED_MAX = 820;
/** Steepest bounce off a paddle edge, radians from horizontal. */
const MAX_BOUNCE = 1.0;
/** Half-spread of the serve angle, radians. */
const SERVE_SPREAD = 0.5;

/** Inner face of each paddle — the plane the ball actually collides with. */
const FACE_L = PADDLE_INSET + PADDLE_W;
const FACE_R = FIELD_W - PADDLE_INSET - PADDLE_W;
const PADDLE_HALF = PADDLE_H / 2;
/**
 * How far the bot may move its paddle in one tick. Below the ball's top speed
 * on purpose: a paddle that can always arrive is a paddle you cannot beat.
 */
const PADDLE_TRACK = 6.1;
/** The bot re-reads the ball this often, not every tick. */
const BOT_REACT_TICKS = 5;
/** How far it mis-leads the ball when it does look. */
const BOT_LAG_SECONDS = 0.05;
const PADDLE_MIN_Y = PADDLE_HALF;
const PADDLE_MAX_Y = FIELD_H - PADDLE_HALF;

/* ---- types -------------------------------------------------------------- */

export type PongInput = {
  /** Where this player wants their paddle, 0 (top) to 1 (bottom) of the field. */
  paddle: number;
};

export type Ball = { x: number; y: number; vx: number; vy: number };

export type PongWorld = {
  tick: number;
  /** xorshift32 state. Never zero. */
  rng: number;
  /** Paddle centres in field units, indexed by seat. Seat 0 is left. */
  paddles: [number, number];
  ball: Ball;
  /** Current ball speed, in units per second. */
  speed: number;
  scores: [number, number];
  /** Ticks left before the serve. 0 means the ball is live. */
  serveIn: number;
  /** Seat the pending serve travels toward — always the player who conceded. */
  serveTo: Seat;
  /** Paddle hits in the current rally, reset on every point. */
  rally: number;
  /** Seat that touched the ball last, for the renderer. Null between points. */
  lastHit: Seat | null;
};

/* ---- helpers ------------------------------------------------------------ */

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

/** One xorshift32 round. Kept in the world so both peers stay in lockstep. */
function nextSeed(state: number): number {
  let x = state | 0;
  x ^= x << 13;
  x |= 0;
  x ^= x >>> 17;
  x ^= x << 5;
  return x | 0;
}

/** Maps a state to 0..1. Cheap and good enough for a serve angle. */
function unit(state: number): number {
  return (state >>> 0) / 4294967296;
}

/** A paddle follows the pointer directly; the engine only keeps it on the table. */
function paddleFrom(input: PongInput | undefined, fallback: number): number {
  const raw = input?.paddle;
  if (typeof raw !== "number" || !Number.isFinite(raw)) return fallback;
  return clamp(raw * FIELD_H, PADDLE_MIN_Y, PADDLE_MAX_Y);
}

/** Sets the ball moving from the centre spot toward `serveTo`. */
function serve(world: PongWorld): PongWorld {
  const rng = nextSeed(world.rng);
  const angle = (unit(rng) - 0.5) * 2 * SERVE_SPREAD;
  const dir = world.serveTo === 1 ? 1 : -1;
  return {
    ...world,
    rng,
    serveIn: 0,
    speed: BALL_SPEED_START,
    ball: {
      x: FIELD_W / 2,
      y: FIELD_H / 2,
      vx: Math.cos(angle) * BALL_SPEED_START * dir,
      vy: Math.sin(angle) * BALL_SPEED_START,
    },
  };
}

/** Awards a point and parks the ball at centre for the countdown. */
function concede(world: PongWorld, conceder: Seat): PongWorld {
  const scorer: Seat = conceder === 0 ? 1 : 0;
  const scores: [number, number] = [world.scores[0], world.scores[1]];
  scores[scorer] += 1;

  return {
    ...world,
    scores,
    serveIn: SERVE_TICKS,
    serveTo: conceder,
    speed: BALL_SPEED_START,
    rally: 0,
    lastHit: null,
    ball: { x: FIELD_W / 2, y: FIELD_H / 2, vx: 0, vy: 0 },
  };
}

/**
 * A paddle bounce. Where the ball struck decides the angle — dead centre sends
 * it back flat, the tips send it away steeply — which is the whole reason Pong
 * is a game and not a screensaver.
 */
function bounce(world: PongWorld, seat: Seat, hitY: number, paddleY: number): PongWorld {
  const offset = clamp((hitY - paddleY) / (PADDLE_HALF + BALL_R), -1, 1);
  const angle = offset * MAX_BOUNCE;
  const speed = Math.min(world.speed + BALL_SPEED_STEP, BALL_SPEED_MAX);
  const dir = seat === 0 ? 1 : -1;

  return {
    ...world,
    speed,
    rally: world.rally + 1,
    lastHit: seat,
    ball: {
      x: seat === 0 ? FACE_L + BALL_R : FACE_R - BALL_R,
      y: hitY,
      vx: Math.cos(angle) * speed * dir,
      vy: Math.sin(angle) * speed,
    },
  };
}

function winnerOf(world: PongWorld): Seat | null {
  if (world.scores[0] >= WIN_SCORE) return 0;
  if (world.scores[1] >= WIN_SCORE) return 1;
  return null;
}

/* ---- the game ----------------------------------------------------------- */

export const pong: RealtimeGameDef<PongWorld, PongInput> = {
  kind: "realtime",
  id: "pong",
  name: "Pong",
  tagline: "Two paddles, one ball",
  blurb:
    "Steer your paddle with the mouse and keep the ball alive. Hit it off the tip to send it back at an angle — first to seven points takes the table.",
  estMinutes: 5,

  dt: 1 / 60,
  width: FIELD_W,
  height: FIELD_H,

  createWorld(seed) {
    const rng = nextSeed(seed | 0 || 0x9e3779b9);
    return {
      tick: 0,
      rng,
      paddles: [FIELD_H / 2, FIELD_H / 2],
      ball: { x: FIELD_W / 2, y: FIELD_H / 2, vx: 0, vy: 0 },
      speed: BALL_SPEED_START,
      scores: [0, 0],
      serveIn: SERVE_TICKS,
      // The opening serve goes to whoever the seed picks; nobody conceded yet.
      serveTo: unit(rng) < 0.5 ? 0 : 1,
      rally: 0,
      lastHit: null,
    };
  },

  emptyInput() {
    return { paddle: 0.5 };
  },

  step(world, inputs, dt) {
    // A finished match holds its last frame. Returning the same world is pure.
    if (winnerOf(world) !== null) return world;

    const paddles: [number, number] = [
      paddleFrom(inputs[0], world.paddles[0]),
      paddleFrom(inputs[1], world.paddles[1]),
    ];

    let next: PongWorld = { ...world, tick: world.tick + 1, paddles };

    // Between points the ball sits on the centre spot until the count runs out.
    if (next.serveIn > 0) {
      next = { ...next, serveIn: next.serveIn - 1 };
      return next.serveIn === 0 ? serve(next) : next;
    }

    const prev = next.ball;
    const x = prev.x + prev.vx * dt;
    let y = prev.y + prev.vy * dt;
    let vy = prev.vy;

    // Top and bottom walls. Reflect off the surface rather than negating vy
    // blindly, so a ball that starts the tick already overlapping can't stick.
    if (y < BALL_R) {
      y = BALL_R + (BALL_R - y);
      vy = Math.abs(vy);
    } else if (y > FIELD_H - BALL_R) {
      const limit = FIELD_H - BALL_R;
      y = limit - (y - limit);
      vy = -Math.abs(vy);
    }
    y = clamp(y, BALL_R, FIELD_H - BALL_R);

    next = { ...next, ball: { x, y, vx: prev.vx, vy } };

    // Paddle faces, tested as a plane crossing so a fast ball can't tunnel.
    if (prev.vx < 0 && prev.x - BALL_R > FACE_L && x - BALL_R <= FACE_L) {
      const t = (FACE_L + BALL_R - prev.x) / (x - prev.x);
      const hitY = prev.y + (y - prev.y) * t;
      if (Math.abs(hitY - paddles[0]) <= PADDLE_HALF + BALL_R) {
        return bounce(next, 0, clamp(hitY, BALL_R, FIELD_H - BALL_R), paddles[0]);
      }
    } else if (prev.vx > 0 && prev.x + BALL_R < FACE_R && x + BALL_R >= FACE_R) {
      const t = (FACE_R - BALL_R - prev.x) / (x - prev.x);
      const hitY = prev.y + (y - prev.y) * t;
      if (Math.abs(hitY - paddles[1]) <= PADDLE_HALF + BALL_R) {
        return bounce(next, 1, clamp(hitY, BALL_R, FIELD_H - BALL_R), paddles[1]);
      }
    }

    // Past a paddle and off the table: the player behind it conceded.
    if (x + BALL_R < 0) return concede(next, 0);
    if (x - BALL_R > FIELD_W) return concede(next, 1);

    return next;
  },

  /**
   * A returner, not a wall.
   *
   * It only commits once the ball is coming at it, and it aims at a point a
   * little off the paddle's centre so the return has an angle on it — a bot
   * that centres every ball plays a rally that never ends. `LAG` is what makes
   * it beatable: it tracks the ball's *current* height rather than solving for
   * where the ball will actually arrive, so a fast, steep shot gets past it.
   */
  bot(world, seat, tick) {
    const me = world.paddles[seat];
    const target = seat === 0 ? 0 : 1;
    const incoming = target === 0 ? world.ball.vx < 0 : world.ball.vx > 0;

    // Between points, and while the ball is leaving, drift back to the middle:
    // covering the centre is the right idle position and it stops the paddle
    // sitting wherever the last rally left it.
    if (world.serveIn > 0 || !incoming) {
      const home = FIELD_H / 2;
      const drift = clamp(home, me - PADDLE_TRACK, me + PADDLE_TRACK);
      return { paddle: clamp(drift, PADDLE_MIN_Y, PADDLE_MAX_Y) / FIELD_H };
    }

    /*
      Re-aims only every few ticks. Tracking every frame made it unbeatable —
      two of these rallied for six minutes without conceding a point — and an
      opponent that never misses is not an opponent, it is a wall. Committing
      late is also the mistake a human actually makes.
    */
    const held = tick - (tick % BOT_REACT_TICKS);
    const bias = world.ball.y < FIELD_H / 2 ? PADDLE_HALF * 0.35 : -PADDLE_HALF * 0.35;
    const want = world.ball.y + world.ball.vy * BOT_LAG_SECONDS * (held % 2 === 0 ? 0 : 1) + bias;
    const stepped = clamp(want, me - PADDLE_TRACK, me + PADDLE_TRACK);
    return { paddle: clamp(stepped, PADDLE_MIN_Y, PADDLE_MAX_Y) / FIELD_H };
  },

  result(world): GameResult {
    const winner = winnerOf(world);
    return winner === null ? { over: false } : { over: true, winner };
  },

  /**
   * The guest's paddle sits under their hand, so snapping it to the host's
   * twenty-times-a-second copy would make it stutter against the mouse. Take
   * the host's world for everything that matters — ball, scores, the clock —
   * but keep the viewer's own paddle where their own input just put it.
   */
  reconcile(predicted, authoritative, viewer) {
    const paddles: [number, number] = [authoritative.paddles[0], authoritative.paddles[1]];
    paddles[viewer] = predicted.paddles[viewer];
    return { ...authoritative, paddles };
  },

  statusFor(world, viewer) {
    const winner = winnerOf(world);
    if (winner !== null) return winner === viewer ? "You took the table" : "Table lost";
    if (world.serveIn > 0) {
      return world.serveTo === viewer ? "Serving to you" : "Serving to your opponent";
    }
    const mine = world.scores[viewer];
    const theirs = world.scores[viewer === 0 ? 1 : 0];
    if (mine === WIN_SCORE - 1 && mine > theirs) return "Match point";
    if (theirs === WIN_SCORE - 1 && theirs > mine) return "Match point against you";
    return null;
  },
};
