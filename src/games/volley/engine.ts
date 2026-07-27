import type { GameResult, RealtimeGameDef, Seat } from "@/games/types";

/**
 * Volley — two half-disc slimes, one net, one ball.
 *
 * Pure and deterministic like every realtime engine: no `Math.random`, no
 * clock, no module state, and the world it is handed comes back untouched.
 * The only chance in the game is the serve nudge, drawn from an xorshift
 * threaded through the world so both peers roll it on the same tick.
 *
 * The floor is not a bounce — it is the end of the rally. Everything else in
 * here exists to make the one interesting collision, ball against slime, feel
 * like a shot you chose rather than one that happened to you.
 */

/* ---- field -------------------------------------------------------------- */

export const FIELD_W = 900;
export const FIELD_H = 520;

/** Slimes stand on this line; a ball reaching it has already lost the rally. */
export const FLOOR_Y = FIELD_H;

export const SLIME_R = 58;
export const BALL_R = 13;

export const NET_W = 14;
export const NET_H = 128;
export const NET_LEFT = FIELD_W / 2 - NET_W / 2;
export const NET_RIGHT = FIELD_W / 2 + NET_W / 2;
export const NET_TOP = FLOOR_Y - NET_H;

export const WIN_SCORE = 7;
/** ~1.25 seconds at 60fps. Counted in ticks — never in wall-clock. */
export const SERVE_TICKS = 75;
/** A rally that outlives this hands the point to whichever side holds the ball. */
export const RALLY_LIMIT = 60 * 25;

/** How high the served ball hangs above the floor before it is released. */
const SERVE_Y = FLOOR_Y - 340;
/** Sideways nudge on the serve, units per second either way. */
const SERVE_NUDGE = 90;

const BALL_GRAVITY = 1050;
const BALL_MAX_SPEED = 900;
/** Walls and the net give a little back, so the ball never gains for free. */
const WALL_BOUNCE = 0.94;
const NET_BOUNCE = 0.8;

/** Reflection off the slime's surface, before the slime's own motion is added. */
const HIT_RESTITUTION = 0.92;
/** How far the shot leans off a mirror bounce and onto the surface normal. */
const HIT_NORMAL_BIAS = 0.55;
/** Share of the slime's velocity handed to the ball. A running hit carries. */
const HIT_TRANSFER_X = 0.55;
const HIT_TRANSFER_Y = 0.45;
/** Minimum speed along the surface normal, so a dead ball still leaves. */
const HIT_MIN_POP = 260;

const SLIME_GRAVITY = 2100;
const SLIME_SPEED = 340;
/** Peaks ~123px, which clears the net by half a slime. */
const SLIME_JUMP_VY = -720;
/** Deliberately feeble: you commit to a jump, you don't fly it. */
const SLIME_AIR_ACCEL = 620;

/* ---- types -------------------------------------------------------------- */

/** Three keys, and that is the whole game. */
export type VolleyInput = {
  left: boolean;
  right: boolean;
  jump: boolean;
};

/** `x`,`y` is the centre of the disc — which on the ground is also its base. */
export type Slime = {
  x: number;
  y: number;
  vx: number;
  vy: number;
  onGround: boolean;
  /** Previous frame's jump state, so a held key doesn't pogo. */
  jumpHeld: boolean;
};

export type VolleyBall = { x: number; y: number; vx: number; vy: number };

export type VolleyWorld = {
  tick: number;
  /** xorshift32 state. Never zero. */
  rng: number;
  /** Indexed by seat. Seat 0 plays the left court. */
  slimes: [Slime, Slime];
  ball: VolleyBall;
  scores: [number, number];
  /** Ticks left before the serve drops. 0 means the ball is live. */
  serveIn: number;
  /** Seat the pending serve hangs over — always the player who conceded. */
  serveTo: Seat;
  /** Ticks the live rally has run, against `RALLY_LIMIT`. */
  rallyTicks: number;
  /** Slime touches in the current rally, reset on every point. */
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

/** Maps a state to 0..1. Cheap and good enough for a serve nudge. */
function unit(state: number): number {
  return (state >>> 0) / 4294967296;
}

/** Where a seat's slime may stand, kept clear of the net posts. */
function courtBounds(seat: Seat): [number, number] {
  return seat === 0
    ? [SLIME_R, NET_LEFT - SLIME_R]
    : [NET_RIGHT + SLIME_R, FIELD_W - SLIME_R];
}

function homeX(seat: Seat): number {
  return seat === 0 ? FIELD_W * 0.25 : FIELD_W * 0.75;
}

function makeSlime(seat: Seat): Slime {
  return { x: homeX(seat), y: FLOOR_Y, vx: 0, vy: 0, onGround: true, jumpHeld: false };
}

function winnerOf(world: VolleyWorld): Seat | null {
  if (world.scores[0] >= WIN_SCORE) return 0;
  if (world.scores[1] >= WIN_SCORE) return 1;
  return null;
}

/* ---- slime -------------------------------------------------------------- */

/**
 * Ground control is instant and air control barely exists — the jump is the
 * commitment, and reading the ball early is what the game asks of you.
 */
function stepSlime(s0: Slime, seat: Seat, input: VolleyInput, dt: number): Slime {
  const s: Slime = { ...s0 };
  const dir = (input.right ? 1 : 0) - (input.left ? 1 : 0);

  if (s.onGround) {
    s.vx = dir * SLIME_SPEED;
  } else if (dir !== 0) {
    s.vx = clamp(s.vx + dir * SLIME_AIR_ACCEL * dt, -SLIME_SPEED, SLIME_SPEED);
  }

  // Edge-triggered, so holding the key doesn't bounce you off the floor.
  if (input.jump && !s.jumpHeld && s.onGround) {
    s.vy = SLIME_JUMP_VY;
    s.onGround = false;
  }
  s.jumpHeld = input.jump;

  s.vy += SLIME_GRAVITY * dt;
  s.x += s.vx * dt;
  s.y += s.vy * dt;

  if (s.y >= FLOOR_Y) {
    s.y = FLOOR_Y;
    s.vy = 0;
    s.onGround = true;
  }

  const [lo, hi] = courtBounds(seat);
  if (s.x < lo) {
    s.x = lo;
    s.vx = 0;
  } else if (s.x > hi) {
    s.x = hi;
    s.vx = 0;
  }

  return s;
}

/* ---- ball --------------------------------------------------------------- */

/**
 * The shot. The normal runs from the slime's centre through the ball, so where
 * on the dome you make contact *is* the aim: off the crown it goes up, off the
 * shoulder it goes sideways and low. The slime's own velocity rides along on
 * top, which is why a hit you ran into is heavier than one you waited for.
 */
function hitOffSlime(ball: VolleyBall, s: Slime): VolleyBall | null {
  const dx = ball.x - s.x;
  const dy = ball.y - s.y;
  // Below the flat face is under the slime, not on it — the ball passes through.
  if (dy > 0) return null;

  const reach = SLIME_R + BALL_R;
  const dist = Math.sqrt(dx * dx + dy * dy);
  if (dist > reach) return null;

  // A ball dead-centre has no normal to speak of; send it straight up.
  const nx = dist === 0 ? 0 : dx / dist;
  const ny = dist === 0 ? -1 : dy / dist;

  let vx = ball.vx;
  let vy = ball.vy;
  const approach = vx * nx + vy * ny;
  if (approach < 0) {
    vx -= (1 + HIT_RESTITUTION) * approach * nx;
    vy -= (1 + HIT_RESTITUTION) * approach * ny;
  }

  // Lean the shot onto the normal. A pure mirror sends a low shoulder contact
  // straight back down into your own floor; leaning turns that same contact
  // into the flat, fast drive you were actually trying to play.
  const reflected = Math.sqrt(vx * vx + vy * vy);
  vx += (nx * reflected - vx) * HIT_NORMAL_BIAS;
  vy += (ny * reflected - vy) * HIT_NORMAL_BIAS;

  vx += s.vx * HIT_TRANSFER_X;
  vy += s.vy * HIT_TRANSFER_Y;

  // Whatever the arithmetic said, the ball leaves the dome.
  const outward = vx * nx + vy * ny;
  if (outward < HIT_MIN_POP) {
    vx += (HIT_MIN_POP - outward) * nx;
    vy += (HIT_MIN_POP - outward) * ny;
  }

  const speed = Math.sqrt(vx * vx + vy * vy);
  if (speed > BALL_MAX_SPEED) {
    const k = BALL_MAX_SPEED / speed;
    vx *= k;
    vy *= k;
  }

  return { x: s.x + nx * reach, y: s.y + ny * reach, vx, vy };
}

/**
 * The net, resolved as a circle against the post's nearest point. That one
 * normal covers all three cases the game needs: straight up off the tape,
 * straight back into the court that hit a face, and a cord-clip off the top
 * corner that dribbles back on the striker's side.
 */
function netBounce(
  ball: VolleyBall,
  nx: number,
  ny: number,
  x: number,
  y: number
): VolleyBall {
  const approach = ball.vx * nx + ball.vy * ny;
  const bounce = approach < 0 ? (1 + NET_BOUNCE) * approach : 0;
  return { x, y, vx: ball.vx - bounce * nx, vy: ball.vy - bounce * ny };
}

function hitNet(ball: VolleyBall): VolleyBall | null {
  const nearX = clamp(ball.x, NET_LEFT, NET_RIGHT);
  const nearY = clamp(ball.y, NET_TOP, FLOOR_Y);
  const dx = ball.x - nearX;
  const dy = ball.y - nearY;
  const dist = Math.sqrt(dx * dx + dy * dy);

  if (dist > 0) {
    if (dist >= BALL_R) return null;
    const nx = dx / dist;
    const ny = dy / dist;
    return netBounce(ball, nx, ny, nearX + nx * BALL_R, nearY + ny * BALL_R);
  }

  // Centre inside the post: at full pace the ball can cross the whole shell in
  // one tick. Leave by the nearest face, which is the one it came in by.
  const up = ball.y - NET_TOP;
  const toLeft = ball.x - NET_LEFT;
  const toRight = NET_RIGHT - ball.x;
  if (up <= toLeft && up <= toRight) return netBounce(ball, 0, -1, ball.x, NET_TOP - BALL_R);
  if (toLeft <= toRight) return netBounce(ball, -1, 0, NET_LEFT - BALL_R, ball.y);
  return netBounce(ball, 1, 0, NET_RIGHT + BALL_R, ball.y);
}

/* ---- points ------------------------------------------------------------- */

/**
 * Awards a point and hangs the next ball over the conceding player's court —
 * over the middle of it, not over their slime, so they still have to go and
 * meet the serve rather than camp under it.
 */
function concede(world: VolleyWorld, conceder: Seat): VolleyWorld {
  const scorer: Seat = conceder === 0 ? 1 : 0;
  const scores: [number, number] = [world.scores[0], world.scores[1]];
  scores[scorer] += 1;

  return {
    ...world,
    scores,
    serveIn: SERVE_TICKS,
    serveTo: conceder,
    rallyTicks: 0,
    rally: 0,
    lastHit: null,
    ball: { x: homeX(conceder), y: SERVE_Y, vx: 0, vy: 0 },
  };
}

/** Releases the hanging ball. Gravity does the rest; the PRNG only leans it. */
function serve(world: VolleyWorld): VolleyWorld {
  const rng = nextSeed(world.rng);
  return {
    ...world,
    rng,
    serveIn: 0,
    ball: {
      x: homeX(world.serveTo),
      y: SERVE_Y,
      vx: (unit(rng) - 0.5) * 2 * SERVE_NUDGE,
      vy: 0,
    },
  };
}

/* ---- bot ---------------------------------------------------------------- */

/**
 * How far ahead the bot will read a ball, in seconds. Past this it plays the
 * ball where it is rather than where it is going, which is what makes it
 * beatable: a high lob hangs longer than this and it commits late to it.
 * Tracking the true landing point made two of these rally until the clock.
 */
const BOT_READ_SECONDS = 0.36;
/**
 * Ticks between glances. In between it plays the ball forward from where it
 * last saw it, which costs nothing while the ball is in free flight and is
 * exactly wrong for a fifth of a second after the other slime strikes it —
 * so it starts every return running the way the ball *was* going.
 */
const BOT_REACT_TICKS = 14;
/**
 * How far off the ball it stands. The normal runs from the slime's centre
 * through the ball, so this is the whole of its aim, and the reach is 71: near
 * the crown the shot goes up and comes back as another lob, and out on the
 * shoulder it goes flat and fast. Flat is what ends a rally, and it is also
 * what it misses when the read was wrong by a slime's width.
 */
const BOT_HIT_OFFSET = 42;
/** Slop before it bothers to move. Without it the slime jitters on the spot. */
const BOT_DEADZONE = 9;
/** Horizontal window a ball has to be inside before the bot leaves the floor. */
const BOT_JUMP_X = 46;
/** Jump at a descending ball inside this height band above the floor. */
const BOT_JUMP_LOW = SLIME_R + BALL_R;
const BOT_JUMP_HIGH = 240;

/* ---- the game ----------------------------------------------------------- */

export const volley: RealtimeGameDef<VolleyWorld, VolleyInput> = {
  kind: "realtime",
  id: "volley",
  name: "Volley",
  tagline: "Two slimes, one net",
  blurb:
    "Half-disc volleyball. Run, jump, and hit the ball off your dome — the crown lifts it, the shoulder fires it flat. Let it touch your floor and the point is theirs; first to seven wins.",
  estMinutes: 5,

  dt: 1 / 60,
  width: FIELD_W,
  height: FIELD_H,

  createWorld(seed) {
    const rng = nextSeed(seed | 0 || 0x9e3779b9);
    // Nobody conceded yet, so the seed picks who receives the opening ball.
    const serveTo: Seat = unit(rng) < 0.5 ? 0 : 1;
    return {
      tick: 0,
      rng,
      slimes: [makeSlime(0), makeSlime(1)],
      ball: { x: homeX(serveTo), y: SERVE_Y, vx: 0, vy: 0 },
      scores: [0, 0],
      serveIn: SERVE_TICKS,
      serveTo,
      rallyTicks: 0,
      rally: 0,
      lastHit: null,
    };
  },

  emptyInput() {
    return { left: false, right: false, jump: false };
  },

  step(world, inputs, dt) {
    // A finished match holds its last frame. Returning the same world is pure.
    if (winnerOf(world) !== null) return world;

    const slimes: [Slime, Slime] = [
      stepSlime(world.slimes[0], 0, inputs[0], dt),
      stepSlime(world.slimes[1], 1, inputs[1], dt),
    ];

    let next: VolleyWorld = { ...world, tick: world.tick + 1, slimes };

    // The ball hangs during the count. You still get to move — that pause is
    // where you set your feet.
    if (next.serveIn > 0) {
      next = { ...next, serveIn: next.serveIn - 1 };
      return next.serveIn === 0 ? serve(next) : next;
    }

    const prev = next.ball;
    let ball: VolleyBall = {
      x: prev.x + prev.vx * dt,
      y: prev.y + prev.vy * dt,
      vx: prev.vx,
      vy: prev.vy + BALL_GRAVITY * dt,
    };

    // Side walls and the ceiling. Reflect off the surface rather than negating
    // blindly, so a ball that starts the tick overlapping can't stick.
    if (ball.x < BALL_R) {
      ball = { ...ball, x: BALL_R + (BALL_R - ball.x), vx: Math.abs(ball.vx) * WALL_BOUNCE };
    } else if (ball.x > FIELD_W - BALL_R) {
      const limit = FIELD_W - BALL_R;
      ball = { ...ball, x: limit - (ball.x - limit), vx: -Math.abs(ball.vx) * WALL_BOUNCE };
    }
    if (ball.y < BALL_R) {
      ball = { ...ball, y: BALL_R + (BALL_R - ball.y), vy: Math.abs(ball.vy) * WALL_BOUNCE };
    }

    // Slimes before the net, so a hit made against the tape still gets pushed
    // back out of it below.
    let rally = next.rally;
    let lastHit = next.lastHit;
    for (const seat of [0, 1] as const) {
      const hit = hitOffSlime(ball, slimes[seat]);
      if (hit === null) continue;
      ball = hit;
      rally += 1;
      lastHit = seat;
      // One touch per tick: a ball wedged against both slimes would otherwise
      // resolve differently depending on which we looked at last.
      break;
    }

    const deflected = hitNet(ball);
    if (deflected !== null) ball = deflected;

    next = { ...next, ball, rally, lastHit, rallyTicks: next.rallyTicks + 1 };

    // The floor ends it. Whichever half the ball landed on loses the point.
    if (ball.y + BALL_R >= FLOOR_Y) {
      return concede(next, ball.x < FIELD_W / 2 ? 0 : 1);
    }

    // And a rally that will not end is ended for it, against the side holding
    // the ball — so an unbreakable stalemate still resolves the match.
    if (next.rallyTicks >= RALLY_LIMIT) {
      return concede(next, ball.x < FIELD_W / 2 ? 0 : 1);
    }

    return next;
  },

  /**
   * A receiver. It only plays the ball on its own half, and it stands to the
   * *back* of it rather than under it — the normal runs from the slime's centre
   * through the ball, so being a slime-width behind the ball is what turns a
   * return into a shot across the net instead of one straight back up.
   *
   * The reading is deliberately short-sighted. It solves the parabola for when
   * the ball drops to hitting height, but only trusts that solution for
   * `BOT_READ_SECONDS`, and it models neither the walls nor the net. A lob, and
   * anything played off the side wall, arrives somewhere it wasn't looking.
   */
  bot(world, seat, tick) {
    const me = world.slimes[seat];
    const live = world.ball;
    const ours = seat === 0 ? live.x < FIELD_W / 2 : live.x >= FIELD_W / 2;

    // What it saw when it last looked, run back along the parabola. Between
    // glances it is playing a ball that has since been hit.
    const lag = (tick % BOT_REACT_TICKS) / 60;
    const seenVy = live.vy - BALL_GRAVITY * lag;
    const ball: VolleyBall = {
      x: live.x - live.vx * lag,
      y: live.y - seenVy * lag - 0.5 * BALL_GRAVITY * lag * lag,
      vx: live.vx,
      vy: seenVy,
    };

    // Where that ball comes down to a height the slime can reach, taking the
    // descending root. One that never gets that low reads as "where it is".
    const contactY = FLOOR_Y - SLIME_R;
    const disc = ball.vy * ball.vy + 2 * BALL_GRAVITY * (contactY - ball.y);
    const fall = disc > 0 ? (-ball.vy + Math.sqrt(disc)) / BALL_GRAVITY : 0;
    const read = clamp(fall, lag, lag + BOT_READ_SECONDS);
    const meet = ball.x + ball.vx * read;

    // Off the ball on the near side, so the shot leaves toward the other court.
    // Off the ball, not off the court: the engine clamps to the court anyway,
    // but aiming inside it stops the slime pinning itself to a wall.
    const [lo, hi] = courtBounds(seat);
    const want = ours
      ? clamp(meet + (seat === 0 ? -BOT_HIT_OFFSET : BOT_HIT_OFFSET), lo, hi)
      : homeX(seat);
    const dx = want - me.x;

    // Meeting the ball high is what puts it away; jumping at one that is out of
    // reach is how you lose the next point standing in the wrong place.
    const above = FLOOR_Y - ball.y;
    const jump =
      ours &&
      me.onGround &&
      ball.vy > 0 &&
      Math.abs(ball.x - me.x) < BOT_JUMP_X &&
      above > BOT_JUMP_LOW &&
      above < BOT_JUMP_HIGH;

    return { left: dx < -BOT_DEADZONE, right: dx > BOT_DEADZONE, jump };
  },

  result(world): GameResult {
    const winner = winnerOf(world);
    return winner === null ? { over: false } : { over: true, winner };
  },

  /**
   * The guest's slime answers their own keys, so snapping it to the host's
   * twenty-times-a-second copy would fight every step they take. Take the
   * host's world for everything that is shared — ball, scores, the clock — and
   * keep the viewer's own slime where their own input just put it.
   */
  reconcile(predicted, authoritative, viewer) {
    const slimes: [Slime, Slime] = [authoritative.slimes[0], authoritative.slimes[1]];
    slimes[viewer] = predicted.slimes[viewer];
    return { ...authoritative, slimes };
  },

  statusFor(world, viewer) {
    const winner = winnerOf(world);
    if (winner !== null) return winner === viewer ? "You took the match" : "Match lost";
    if (world.serveIn > 0) {
      return world.serveTo === viewer ? "Your serve" : "Opponent's serve";
    }
    const mine = world.scores[viewer];
    const theirs = world.scores[viewer === 0 ? 1 : 0];
    if (mine === WIN_SCORE - 1 && mine > theirs) return "Match point";
    if (theirs === WIN_SCORE - 1 && theirs > mine) return "Match point against you";
    return null;
  },
};
