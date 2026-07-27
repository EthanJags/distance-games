import type { GameResult, RealtimeGameDef, Seat } from "@/games/types";

/**
 * Derby — two cars, one ball, two goals.
 *
 * The cars are modelled the same way Circuit models them: a heading that turns,
 * a velocity resolved onto the car's own axes, and tyres that refuse the lateral
 * component. The one thing added on top is boost, and boost is the game — a
 * fifty-fifty for the ball is won by whoever spends the meter, so the meter
 * refills slowly enough that spending it is a decision.
 *
 * Everything here is pure: no `Math.random`, no clock but `dt`, no mutation of
 * the world that came in. Both peers run this same `step`, so a stray random or
 * a wall-clock read shows up as the two screens quietly disagreeing. The only
 * chance in the game — the kick-off nudge — comes from an xorshift threaded
 * through the world and seeded by the server.
 */

/* ---- pitch --------------------------------------------------------------- */

export const FIELD_W = 960;
export const FIELD_H = 600;

export const CX = FIELD_W / 2;
export const CY = FIELD_H / 2;

/** How far the net sits behind the goal line. Dead ground, drawn not played. */
export const GOAL_DEPTH = 34;
/** Half the goal mouth. Two car-widths of target, roughly. */
export const GOAL_HALF = 95;

/** The end walls. Seat 0 defends the left line, seat 1 the right. */
export const GOAL_LINE_L = GOAL_DEPTH;
export const GOAL_LINE_R = FIELD_W - GOAL_DEPTH;

/**
 * The corners are rounded, and that is a rule rather than decoration: a square
 * corner is a pocket, and a ball shoved into a pocket can only ever be shoved
 * further in — there is no side for the other car to attack it from. Rounding
 * them means every point on the boards has a wall you can come at from either
 * direction, so the ball always comes back out.
 */
export const CORNER_R = 120;

/** The centre circle, for the renderer and for nothing else. */
export const CENTRE_R = 96;

export const CAR_LENGTH = 34;
export const CAR_WIDTH = 19;
/** Collision radius. Deliberately smaller than the body so nudges feel fair. */
const CAR_R = 15;

export const BALL_R = 13;
const POST_R = 5;

export const WIN_SCORE = 5;
/** Three minutes of live play. Counted in ticks — never in wall-clock. */
export const MATCH_TICKS = 60 * 60 * 3;
/** ~1.5 seconds at 60fps, the pause after a goal. */
export const KICKOFF_TICKS = 90;

/* ---- car ----------------------------------------------------------------- */

export const BOOST_MAX = 100;
/** Both cars start every kick-off with the same third of a tank. */
const KICKOFF_BOOST = 34;
/** Per second. Slow enough that a full tank is worth saving for one duel. */
const BOOST_REGEN = 13;
const BOOST_DRAIN = 45;
const BOOST_ACCEL = 330;

const ACCEL = 230;
const DRAG = 0.85;
/** Cruising terminal is ACCEL/DRAG ≈ 270; boost pulls past it, drag drags back. */
const CRUISE_SPEED = 270;
const TOP_SPEED = 430;
const REVERSE_MAX = 110;
const BRAKE_DECEL = 340;
/** How hard the tyres refuse to slide sideways, per second. */
const GRIP = 7.5;

const STEER_RATE = 3.2;
/** Speed at which steering reaches full authority; below it, it tapers to nil. */
const STEER_FULL_SPEED = 60;
/** Fraction of steering lost flat out, so a boosting car commits to its line. */
const STEER_HIGH_TRIM = 0.45;
/** Steering a stalled car still gets, provided the throttle is doing something. */
const STALL_STEER_SPEED = 24;

/* ---- ball ---------------------------------------------------------------- */

const BALL_DRAG = 0.3;
const BALL_REST = 0.82;
const BALL_MAX_SPEED = 950;

/** A heavy car against a light ball: the ball leaves, the car barely notices. */
const CAR_MASS = 6;
const BALL_MASS = 1;
const CAR_BALL_REST = 0.75;
/** Car on car: a shove, not a weld. */
const CAR_CAR_REST = 0.35;

/** Kick-off drift, so no two restarts are the same ball. */
const KICK_NUDGE = 90;
/** Half-spread either side of straight across the pitch, radians. */
const KICK_SPREAD = 0.6;

/** Kick-off spots, measured back from the centre spot. */
const KICKOFF_BACK = 214;
/** The conceding side starts marginally closer to the ball. */
const KICKOFF_NEAR = 178;

/* ---- types --------------------------------------------------------------- */

export type SoccerInput = {
  /** -1 reverse/brake … 1 full throttle. */
  throttle: number;
  /** -1 left … 1 right. */
  steer: number;
  boost: boolean;
};

export type SoccerCar = {
  x: number;
  y: number;
  /** Radians, 0 = facing +x. */
  heading: number;
  vx: number;
  vy: number;
  /** Meter remaining, 0..BOOST_MAX. */
  boost: number;
  /** Burning this tick. Carried for the renderer; `step` has already decided it. */
  boosting: boolean;
};

export type SoccerBall = { x: number; y: number; vx: number; vy: number };

export type SoccerWorld = {
  tick: number;
  /** Live match ticks. Stops during a kick-off, so the clock never bleeds away. */
  clock: number;
  /** xorshift32 state. Never zero. */
  rng: number;
  cars: [SoccerCar, SoccerCar];
  ball: SoccerBall;
  scores: [number, number];
  /** Ticks left before the ball is live. 0 means play on. */
  kickoffIn: number;
  /** Seat that conceded the pending kick-off, and so gets the near spot. */
  conceded: Seat | null;
  /** Seat that scored the goal this kick-off follows, for the renderer. */
  lastGoal: Seat | null;
  /** Seat that touched the ball last, for the renderer. Null at a kick-off. */
  lastTouch: Seat | null;
};

/* ---- helpers ------------------------------------------------------------- */

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

const TAU = Math.PI * 2;

function wrapAngle(a: number): number {
  let out = a % TAU;
  if (out > Math.PI) out -= TAU;
  else if (out < -Math.PI) out += TAU;
  return out;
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

/** Maps a state to 0..1. Cheap and good enough for a kick-off angle. */
function unit(state: number): number {
  return (state >>> 0) / 4294967296;
}

const IDLE: SoccerInput = { throttle: 0, steer: 0, boost: false };

/** Anything that moves and can hit a wall. */
type Body = { x: number; y: number; vx: number; vy: number };

/**
 * The four corner arcs, as the centre of the circle each one curves around and
 * the quadrant it governs. A body is only tested against the corner it is
 * actually standing in, so the middle of the pitch costs nothing.
 */
const CORNERS: readonly { cx: number; cy: number; sx: number; sy: number }[] = [
  { cx: GOAL_LINE_L + CORNER_R, cy: CORNER_R, sx: -1, sy: -1 },
  { cx: GOAL_LINE_R - CORNER_R, cy: CORNER_R, sx: 1, sy: -1 },
  { cx: GOAL_LINE_L + CORNER_R, cy: FIELD_H - CORNER_R, sx: -1, sy: 1 },
  { cx: GOAL_LINE_R - CORNER_R, cy: FIELD_H - CORNER_R, sx: 1, sy: 1 },
];

/** Holds a body inside whichever corner arc it has wandered into. */
function clampCorners(body: Body, radius: number, restitution: number): void {
  for (const c of CORNERS) {
    if ((body.x - c.cx) * c.sx <= 0 || (body.y - c.cy) * c.sy <= 0) continue;
    const dx = body.x - c.cx;
    const dy = body.y - c.cy;
    const d = Math.sqrt(dx * dx + dy * dy);
    const limit = CORNER_R - radius;
    if (d <= limit) continue;

    const nx = dx / d;
    const ny = dy / d;
    body.x = c.cx + nx * limit;
    body.y = c.cy + ny * limit;

    const along = body.vx * nx + body.vy * ny;
    if (along <= 0) return;
    body.vx -= nx * along * (1 + restitution);
    body.vy -= ny * along * (1 + restitution);
    return;
  }
}

/* ---- car physics --------------------------------------------------------- */

/**
 * One car, one tick. Heading turns first, then the world velocity is resolved
 * onto the new axes — that is where the slide comes from — then engine, boost,
 * brakes and tyres act, and only then does the car move.
 */
function stepCar(car: SoccerCar, input: SoccerInput, dt: number): SoccerCar {
  const throttle = clamp(input.throttle, -1, 1);
  const steer = clamp(input.steer, -1, 1);
  const burning = input.boost === true && car.boost > 0;

  // --- steering ------------------------------------------------------------
  const forward0 = car.vx * Math.cos(car.heading) + car.vy * Math.sin(car.heading);
  const rolling = Math.abs(forward0);
  // A parked car cannot pirouette, and a flat-out one cannot flick. But a car
  // held at a standstill with power on still has to be able to work its nose
  // round, or a pitch with walls on all four sides becomes a set of traps: the
  // boards zero the velocity every tick, `rolling` never leaves zero, and the
  // car is pinned facing the wall forever with the throttle buried.
  const turning = Math.max(rolling, throttle !== 0 ? STALL_STEER_SPEED : 0);
  const authority =
    clamp(turning / STEER_FULL_SPEED, 0, 1) *
    (1 - STEER_HIGH_TRIM * clamp(rolling / CRUISE_SPEED, 0, 1));
  // Reversing steers like reversing: the nose swings the other way. At a
  // standstill it is the throttle, not the last velocity, that says which.
  const sense = forward0 < -1 ? -1 : forward0 > 1 ? 1 : throttle < 0 ? -1 : 1;
  const heading = wrapAngle(car.heading + steer * STEER_RATE * authority * sense * dt);

  const cos = Math.cos(heading);
  const sin = Math.sin(heading);
  let forward = car.vx * cos + car.vy * sin;
  let lateral = -car.vx * sin + car.vy * cos;

  // --- engine, boost, brakes -----------------------------------------------
  if (throttle > 0) {
    forward += ACCEL * throttle * dt;
  } else if (throttle < 0) {
    if (forward > 1) forward += BRAKE_DECEL * throttle * dt;
    else forward += ACCEL * 0.55 * throttle * dt;
  }
  // Boost pushes whatever the throttle is doing, exactly as it should: you can
  // burn the tank without touching the accelerator.
  if (burning) forward += BOOST_ACCEL * dt;
  forward -= forward * DRAG * dt;
  forward = clamp(forward, -REVERSE_MAX, TOP_SPEED);

  // --- tyres ---------------------------------------------------------------
  lateral -= lateral * clamp(GRIP * dt, 0, 1);

  const vx = forward * cos - lateral * sin;
  const vy = forward * sin + lateral * cos;

  // The boards are a dead stop, not a trampoline: keeping the velocity would let
  // a car load up against the wall and ping off when it finally turns. The end
  // walls run the full height, so the goal mouth is somewhere only the ball goes
  // and parking on your own line is goalkeeping, not hiding in the net.
  const body: Body = { x: car.x + vx * dt, y: car.y + vy * dt, vx, vy };
  if (body.x < GOAL_LINE_L + CAR_R) {
    body.x = GOAL_LINE_L + CAR_R;
    if (body.vx < 0) body.vx = 0;
  } else if (body.x > GOAL_LINE_R - CAR_R) {
    body.x = GOAL_LINE_R - CAR_R;
    if (body.vx > 0) body.vx = 0;
  }
  if (body.y < CAR_R) {
    body.y = CAR_R;
    if (body.vy < 0) body.vy = 0;
  } else if (body.y > FIELD_H - CAR_R) {
    body.y = FIELD_H - CAR_R;
    if (body.vy > 0) body.vy = 0;
  }
  clampCorners(body, CAR_R, 0);

  const boost = clamp(
    burning ? car.boost - BOOST_DRAIN * dt : car.boost + BOOST_REGEN * dt,
    0,
    BOOST_MAX
  );

  return {
    x: body.x,
    y: body.y,
    heading,
    vx: body.vx,
    vy: body.vy,
    boost,
    boosting: burning,
  };
}

/**
 * Panel-to-panel contact. Both cars are separated by half the overlap each and
 * most of the closing speed is thrown away, so a shunt costs both drivers and
 * the maths cannot favour whichever car was stepped first. Bumping someone off
 * the ball is a tactic; welding yourself to them is not.
 */
function resolveCarContact(a: SoccerCar, b: SoccerCar): void {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const d2 = dx * dx + dy * dy;
  const min = CAR_R * 2;
  if (d2 >= min * min) return;

  const d = Math.sqrt(d2);
  // Perfectly stacked cars (only reachable by a pathological snapshot) get
  // pushed apart along x rather than dividing by zero.
  const nx = d > 0.0001 ? dx / d : 1;
  const ny = d > 0.0001 ? dy / d : 0;
  const push = (min - d) / 2;

  a.x -= nx * push;
  a.y -= ny * push;
  b.x += nx * push;
  b.y += ny * push;

  const closing = (b.vx - a.vx) * nx + (b.vy - a.vy) * ny;
  if (closing >= 0) return;
  const impulse = closing * (1 + CAR_CAR_REST) * 0.5;
  a.vx += nx * impulse;
  a.vy += ny * impulse;
  b.vx -= nx * impulse;
  b.vy -= ny * impulse;
}

function capBall(ball: SoccerBall): void {
  const speed = Math.sqrt(ball.vx * ball.vx + ball.vy * ball.vy);
  if (speed <= BALL_MAX_SPEED) return;
  const k = BALL_MAX_SPEED / speed;
  ball.vx *= k;
  ball.vy *= k;
}

/**
 * Car against ball: an elastic impulse along the contact normal, with the car
 * six times the heavier body. The exchange is driven by the closing speed, so a
 * car arriving at 400 hits a far better ball than one arriving at 100 — which is
 * the entire reason to spend boost.
 *
 * Returns true on contact, so the caller can record who touched it last.
 */
function resolveCarBall(car: SoccerCar, ball: SoccerBall): boolean {
  const dx = ball.x - car.x;
  const dy = ball.y - car.y;
  const d2 = dx * dx + dy * dy;
  const min = CAR_R + BALL_R;
  if (d2 >= min * min) return false;

  const d = Math.sqrt(d2);
  const nx = d > 0.0001 ? dx / d : 1;
  const ny = d > 0.0001 ? dy / d : 0;

  // The light body takes almost all of the separation.
  const overlap = min - d;
  ball.x += nx * overlap * 0.85;
  ball.y += ny * overlap * 0.85;
  car.x -= nx * overlap * 0.15;
  car.y -= ny * overlap * 0.15;

  const closing = (ball.vx - car.vx) * nx + (ball.vy - car.vy) * ny;
  // Already separating — a graze still counts as a touch, but adds nothing.
  if (closing >= 0) return true;

  const j = (-(1 + CAR_BALL_REST) * closing) / (1 / CAR_MASS + 1 / BALL_MASS);
  ball.vx += (nx * j) / BALL_MASS;
  ball.vy += (ny * j) / BALL_MASS;
  car.vx -= (nx * j) / CAR_MASS;
  car.vy -= (ny * j) / CAR_MASS;
  capBall(ball);
  return true;
}

/** A goalpost: a fat point the ball rings off, at each edge of the mouth. */
function resolvePost(ball: SoccerBall, px: number, py: number): void {
  const dx = ball.x - px;
  const dy = ball.y - py;
  const d2 = dx * dx + dy * dy;
  const min = BALL_R + POST_R;
  if (d2 >= min * min) return;

  const d = Math.sqrt(d2);
  const nx = d > 0.0001 ? dx / d : 1;
  const ny = d > 0.0001 ? dy / d : 0;
  ball.x = px + nx * min;
  ball.y = py + ny * min;

  const along = ball.vx * nx + ball.vy * ny;
  if (along >= 0) return;
  const bounce = -(1 + BALL_REST) * along;
  ball.vx += nx * bounce;
  ball.vy += ny * bounce;
}

/**
 * The ball, one tick: drag, then move, then the boards. Walls reflect off the
 * surface rather than negating velocity blindly, so a ball that starts the tick
 * already overlapping can't stick. The end walls are solid everywhere except
 * across the mouth, which is the only way out of the pitch.
 */
function stepBall(ball: SoccerBall, dt: number): SoccerBall {
  const decay = clamp(1 - BALL_DRAG * dt, 0, 1);
  const vx = ball.vx * decay;
  let vy = ball.vy * decay;
  const x = ball.x + vx * dt;
  let y = ball.y + vy * dt;

  if (y < BALL_R) {
    y = BALL_R + (BALL_R - y);
    vy = Math.abs(vy) * BALL_REST;
  } else if (y > FIELD_H - BALL_R) {
    const limit = FIELD_H - BALL_R;
    y = limit - (y - limit);
    vy = -Math.abs(vy) * BALL_REST;
  }
  y = clamp(y, BALL_R, FIELD_H - BALL_R);

  const next: SoccerBall = { x, y, vx, vy };
  resolvePost(next, GOAL_LINE_L, CY - GOAL_HALF);
  resolvePost(next, GOAL_LINE_L, CY + GOAL_HALF);
  resolvePost(next, GOAL_LINE_R, CY - GOAL_HALF);
  resolvePost(next, GOAL_LINE_R, CY + GOAL_HALF);

  if (Math.abs(next.y - CY) >= GOAL_HALF) {
    if (next.x < GOAL_LINE_L + BALL_R) {
      const limit = GOAL_LINE_L + BALL_R;
      next.x = limit + (limit - next.x);
      next.vx = Math.abs(next.vx) * BALL_REST;
    } else if (next.x > GOAL_LINE_R - BALL_R) {
      const limit = GOAL_LINE_R - BALL_R;
      next.x = limit - (next.x - limit);
      next.vx = -Math.abs(next.vx) * BALL_REST;
    }
    next.x = clamp(next.x, GOAL_LINE_L + BALL_R, GOAL_LINE_R - BALL_R);
  }

  clampCorners(next, BALL_R, BALL_REST);
  return next;
}

/* ---- restarts ------------------------------------------------------------ */

function kickoffCar(seat: Seat, conceded: Seat | null): SoccerCar {
  const back = conceded === seat ? KICKOFF_NEAR : KICKOFF_BACK;
  return {
    x: seat === 0 ? CX - back : CX + back,
    y: CY,
    heading: seat === 0 ? 0 : Math.PI,
    vx: 0,
    vy: 0,
    boost: KICKOFF_BOOST,
    boosting: false,
  };
}

/** Awards the goal and parks everything on its kick-off spot for the countdown. */
function concede(world: SoccerWorld, conceder: Seat): SoccerWorld {
  const scorer: Seat = conceder === 0 ? 1 : 0;
  const scores: [number, number] = [world.scores[0], world.scores[1]];
  scores[scorer] += 1;

  return {
    ...world,
    scores,
    kickoffIn: KICKOFF_TICKS,
    conceded: conceder,
    lastGoal: scorer,
    lastTouch: null,
    cars: [kickoffCar(0, conceder), kickoffCar(1, conceder)],
    ball: { x: CX, y: CY, vx: 0, vy: 0 },
  };
}

/**
 * Releases the ball. The nudge runs roughly across the pitch rather than at a
 * goal, so neither side is handed a shot — but the exact angle comes off the
 * PRNG, which is what stops every restart being the same race to the same spot.
 */
function kickoff(world: SoccerWorld): SoccerWorld {
  const r1 = nextSeed(world.rng);
  const r2 = nextSeed(r1);
  const side = unit(r1) < 0.5 ? -1 : 1;
  const angle = side * (Math.PI / 2) + (unit(r2) - 0.5) * 2 * KICK_SPREAD;
  return {
    ...world,
    rng: r2,
    kickoffIn: 0,
    lastGoal: null,
    ball: {
      x: CX,
      y: CY,
      vx: Math.cos(angle) * KICK_NUDGE,
      vy: Math.sin(angle) * KICK_NUDGE,
    },
  };
}

/* ---- readouts ------------------------------------------------------------ */

/** Live ticks left on the match clock; 0 once time is up. */
export function ticksLeft(world: SoccerWorld): number {
  return Math.max(0, MATCH_TICKS - world.clock);
}

/** The clock as `m:ss`, rounded up so it only shows 0:00 when it really is. */
export function formatClock(ticks: number): string {
  const seconds = Math.ceil(ticks / 60);
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return `${m}:${s < 10 ? "0" : ""}${s}`;
}

function outcome(world: SoccerWorld): GameResult {
  if (world.scores[0] >= WIN_SCORE) return { over: true, winner: 0 };
  if (world.scores[1] >= WIN_SCORE) return { over: true, winner: 1 };
  if (world.clock < MATCH_TICKS) return { over: false };
  if (world.scores[0] === world.scores[1]) return { over: true, winner: null };
  return { over: true, winner: world.scores[0] > world.scores[1] ? 0 : 1 };
}

/* ---- bot ----------------------------------------------------------------- */

/**
 * Ticks between reads of the ball. Between them its picture is stale, so it
 * arrives at a moving ball fractionally behind where the ball actually is —
 * which is how a fifty-fifty gets lost. Reading every tick made it win every
 * contact, and an opponent that wins every contact is a wall.
 */
const BOT_REACT = 6;
/** How far off the ball it stages when it has to come round the far side. */
const BOT_SWING = 95;
/** Bulge on that swing, so the approach arcs around the ball, not through it. */
const BOT_ARC = 70;
/** Extra bulge earned by closeness, so a car on the ball peels off hard. */
const BOT_PEEL = 170;
/** Reach at which a contact is imminent enough to be worth refusing. */
const BOT_TOUCH = 46;
/** Seconds of travel it looks ahead for a wall, and the room it wants left. */
const BOT_WALL_LOOK = 0.28;
const BOT_CLEARANCE = CAR_R + 22;
/** Behind-the-ball test, px along the shooting line. */
const BOT_BEHIND = 22;
/** Inside this of its own line, a ball has no reachable far side; see `bot`. */
const BOT_PANIC = 150;
/** Distance over which the aim swings back from a clearance to the goal. */
const BOT_PANIC_FADE = 220;
/** The clearance direction, unit: up the pitch but mostly across it. */
const BOT_CLEAR_X = 0.37;
const BOT_CLEAR_Y = 0.93;
/** How far off its own line it holds station when defending. */
const BOT_GUARD = 165;
/** Ball this deep in its own half with the bot the wrong side of it: go home. */
const BOT_RETREAT = 300;
/** Meter it will not spend, so there is always something left for a duel. */
const BOT_BOOST_KEEP = 22;
/** Cone, range and lateral slop inside which boost is a shot, not a waste. */
const BOT_SHOT_CONE = 0.3;
const BOT_SHOT_RANGE = 280;
const BOT_ON_LINE = 34;
/** How much cheaper the opponent's route to the ball must be before it gives up on it. */
const BOT_CONCEDE = 30;

/* ---- the game ------------------------------------------------------------ */

export const soccer: RealtimeGameDef<SoccerWorld, SoccerInput> = {
  kind: "realtime",
  id: "soccer",
  name: "Derby",
  tagline: "Two cars, one ball",
  blurb:
    "Drive a car at a ball and try to put it through the other end. Boost is the whole game — spend it to win the fifty-fifty, and it refills slowly enough that you have to choose. First to five goals, or whoever leads when the clock runs out.",
  estMinutes: 6,

  dt: 1 / 60,
  width: FIELD_W,
  height: FIELD_H,

  createWorld(seed) {
    return {
      tick: 0,
      clock: 0,
      rng: nextSeed(seed | 0 || 0x9e3779b9),
      cars: [kickoffCar(0, null), kickoffCar(1, null)],
      ball: { x: CX, y: CY, vx: 0, vy: 0 },
      scores: [0, 0],
      kickoffIn: KICKOFF_TICKS,
      // Nobody has conceded at the opening whistle, so the spots are level.
      conceded: null,
      lastGoal: null,
      lastTouch: null,
    };
  },

  emptyInput() {
    return { throttle: 0, steer: 0, boost: false };
  },

  step(world, inputs, dt) {
    // A finished match holds its last frame. Returning the same world is pure.
    if (outcome(world).over) return world;

    const tick = world.tick + 1;

    // Between goals everyone sits on their spot. The match clock sits with them.
    if (world.kickoffIn > 0) {
      const next: SoccerWorld = { ...world, tick, kickoffIn: world.kickoffIn - 1 };
      return next.kickoffIn === 0 ? kickoff(next) : next;
    }

    // Everything below builds fresh bodies, so they may be mutated freely — the
    // world we were handed is never touched.
    const cars: [SoccerCar, SoccerCar] = [
      stepCar(world.cars[0], inputs[0] ?? IDLE, dt),
      stepCar(world.cars[1], inputs[1] ?? IDLE, dt),
    ];
    resolveCarContact(cars[0], cars[1]);

    const ball = stepBall(world.ball, dt);
    let lastTouch = world.lastTouch;
    // Seat order is fixed rather than nearest-first: both peers must agree on
    // who gets the impulse when two cars arrive on the same tick.
    if (resolveCarBall(cars[0], ball)) lastTouch = 0;
    if (resolveCarBall(cars[1], ball)) lastTouch = 1;

    const next: SoccerWorld = { ...world, tick, clock: world.clock + 1, cars, ball, lastTouch };

    // Read the line after contact, so a ball shoved over it still counts.
    if (ball.x <= GOAL_LINE_L && Math.abs(ball.y - CY) < GOAL_HALF) return concede(next, 0);
    if (ball.x >= GOAL_LINE_R && Math.abs(ball.y - CY) < GOAL_HALF) return concede(next, 1);

    return next;
  },

  /**
   * A striker with a conscience.
   *
   * The rule it never breaks is the one that keeps it from scoring at its own
   * end: it only drives through the ball from the far side of the shooting
   * line, and when it is on the wrong side it arcs round rather than shoving.
   * On top of that it judges two things. Boost is spent only on a shot already
   * lined up or on getting home to a mouth the ball is running at — never to
   * trundle up the pitch, and never down to nothing. And when the opponent will
   * plainly win the ball in its own half it stops chasing and sits between the
   * ball and the goal, because a challenge you lose is a challenge that leaves
   * the mouth open.
   *
   * Its flaw is timing: it sees the ball up to `BOT_REACT` ticks late, so a
   * moving ball is one it arrives behind. That is worth a lot — the same
   * controller handed a fresh picture every tick beats this one 14-8 over 24
   * matches — and it is the handle a human has on it. Hit the ball hard and
   * across it, and bait it into a swing it cannot reverse.
   */
  bot(world, seat, tick) {
    const me = world.cars[seat];
    // Between goals everyone sits on their spot, and `step` ignores input.
    if (!me || world.kickoffIn > 0) return IDLE;

    // The pitch has exactly two ends: the one you attack and the one you defend.
    const attackX = seat === 0 ? GOAL_LINE_R : GOAL_LINE_L;
    const ownX = seat === 0 ? GOAL_LINE_L : GOAL_LINE_R;
    const foe = world.cars[seat === 0 ? 1 : 0];
    const ball = world.ball;

    // Lead the ball by roughly the time it takes to reach it, less however
    // stale this read is. Close in, the staleness wins and it aims behind.
    const rough = Math.abs(ball.x - me.x) + Math.abs(ball.y - me.y);
    const horizon = clamp(rough / 1400, 0, 0.32) - (tick % BOT_REACT) / 60;
    const px = clamp(ball.x + ball.vx * horizon, GOAL_LINE_L, GOAL_LINE_R);
    const py = clamp(ball.y + ball.vy * horizon, BALL_R, FIELD_H - BALL_R);

    // Where to hit the ball: at the mouth from anywhere useful. But a ball on
    // your own line has no reachable far side — the boards are there — so as it
    // gets deep the aim swings across the pitch and the shot becomes a
    // clearance. Insisting on the goal down there is how a striker ends up
    // grinding its own net, and every own goal it used to score started so.
    const sx = attackX - px;
    const sy = CY - py;
    const slen = Math.sqrt(sx * sx + sy * sy) || 1;
    const depth = Math.abs(px - ownX);
    const panic = 1 - clamp((depth - BOT_PANIC) / BOT_PANIC_FADE, 0, 1);
    const outX = (seat === 0 ? 1 : -1) * BOT_CLEAR_X;
    const outY = py < CY ? -BOT_CLEAR_Y : BOT_CLEAR_Y;
    let ux = (sx / slen) * (1 - panic) + outX * panic;
    let uy = (sy / slen) * (1 - panic) + outY * panic;
    const ulen = Math.sqrt(ux * ux + uy * uy) || 1;
    ux /= ulen;
    uy /= ulen;

    const mx = me.x - px;
    const my = me.y - py;
    const reach = Math.sqrt(mx * mx + my * my);
    const along = mx * ux + my * uy;
    const offLine = Math.abs(mx * -uy + my * ux);
    // Behind the ball is not enough to hit it well: a car off to one side pokes
    // the ball across the face of the goal instead of into it. So the far side
    // is a cone rather than a half-plane, and it narrows as the ball gets close
    // — far out anything will do, but the last car's length has to be straight.
    const behind = along < -BOT_BEHIND && offLine < BOT_ON_LINE + reach * 0.35;

    // Who wins the ball, counting the detour a car on the wrong side must make.
    // The opponent's line runs at the other mouth, so it gets its own test.
    const fx = px - foe.x;
    const fy = py - foe.y;
    const flen = Math.sqrt(fx * fx + fy * fy);
    const hx = ownX - px;
    const hy = CY - py;
    const hlen = Math.sqrt(hx * hx + hy * hy) || 1;
    const foeBehind = (-fx * hx - fy * hy) / hlen < -BOT_BEHIND;
    const cost = reach + (behind ? 0 : BOT_SWING * 2);
    const foeCost = flen + (foeBehind ? 0 : BOT_SWING * 2);

    // Only ever gives up on the ball in its own half; conceding the midfield
    // would just hand over the pitch. Being the wrong side of a ball that is
    // already deep counts as giving it up — the swing round would take it past
    // its own mouth, which is precisely when a miss costs a goal.
    const homeward = seat === 0 ? px < CX : px > CX;
    const defend =
      homeward && (foeCost < cost - BOT_CONCEDE || (depth < BOT_RETREAT && !behind));

    let aimX: number;
    let aimY: number;
    let throttle = 1;
    if (defend) {
      // On the line from the goal to the ball, but never past the ball — being
      // goal-side is the whole point, and a contact from there is a clearance.
      const gx = px - ownX;
      const gy = py - CY;
      const glen = Math.sqrt(gx * gx + gy * gy) || 1;
      const stand = Math.min(BOT_GUARD, glen * 0.6);
      aimX = ownX + (gx / glen) * stand;
      aimY = CY + (gy / glen) * stand;
      const dx = aimX - me.x;
      const dy = aimY - me.y;
      // On station: creep at the ball rather than parking and watching it.
      if (dx * dx + dy * dy < 60 * 60) {
        aimX = px;
        aimY = py;
        throttle = 0.45;
      }
    } else if (behind) {
      aimX = px + ux * 26;
      aimY = py + uy * 26;
    } else {
      // Round the far side: back off along the shooting line, bulging to
      // whichever side the car is already on so the arc misses the ball. The
      // bulge grows as the ball gets closer, and that is the important part —
      // a car already touching a ball it is the wrong side of has to peel off
      // sideways, because anything else is a shove toward its own goal. Every
      // own goal it scored came from swinging round through the ball.
      const side = mx * -uy + my * ux < 0 ? -1 : 1;
      const arc = BOT_ARC + clamp(BOT_PEEL - reach, 0, BOT_PEEL) * clamp((along + 10) / 40, 0, 1);
      aimX = clamp(px - ux * BOT_SWING - uy * side * arc, GOAL_LINE_L + 30, GOAL_LINE_R - 30);
      aimY = clamp(py - uy * BOT_SWING + ux * side * arc, 30, FIELD_H - 30);
    }

    const gapX = aimX - me.x;
    const gapY = aimY - me.y;
    const delta = wrapAngle(Math.atan2(gapY, gapX) - me.heading);
    const steer = clamp(delta * 2.4, -1, 1);
    const speed = Math.sqrt(me.vx * me.vx + me.vy * me.vy);

    // A car cannot turn tighter than its own radius, and flat out that radius is
    // about sixty pixels — wider than the swing it is trying to make round a
    // loose ball. Left alone it orbits at full lock forever, which is exactly
    // what it used to do. The way out is the one a real driver uses: scrub
    // speed until the corner fits.
    if (Math.abs(delta) > 0.8 && gapX * gapX + gapY * gapY < speed * speed * 0.2) {
      throttle = -0.6;
    }

    // The conscience, and the one rule that overrides every plan above: a ball
    // leaves along the line from car to ball, so a contact about to happen down
    // its own end with that line pointing homeward gets refused, and the car
    // goes the other way — whichever of forward and back that happens to be.
    // It is gated on actually closing: refusing on position alone left it
    // parked a car's length from a dead ball for the rest of the match.
    const face = seat === 0 ? 1 : -1;
    const toBallX = px - me.x;
    const toBallY = py - me.y;
    if (
      homeward &&
      reach > 0 &&
      reach < BOT_TOUCH &&
      (toBallX / reach) * face < -0.3 &&
      (me.vx * toBallX + me.vy * toBallY) / reach > 25
    ) {
      const onNose = Math.cos(me.heading) * toBallX + Math.sin(me.heading) * toBallY > 0;
      return { throttle: onNose ? -1 : 1, steer: onNose ? -steer : steer, boost: false };
    }

    // Slow means either turning round or leaning on the boards, and from in
    // here there is no telling which. Backing off fixes both. Against a wall it
    // does so on a beat rather than every tick, because a car that reverses the
    // instant it slows never gets a shot away in the first place. Reversing
    // flips the steering sense, so the input flips with it.
    const pinned =
      me.x < GOAL_LINE_L + 40 || me.x > GOAL_LINE_R - 40 || me.y < 40 || me.y > FIELD_H - 40;
    if (speed < 45 && (Math.abs(delta) > 1.7 || (pinned && (tick + seat * 71) % 150 < 45))) {
      return { throttle: -1, steer: -steer, boost: false };
    }

    // Lift before the boards, but only when actually driving at them and only
    // with the ball somewhere else: a car buried in a wall is a car that is not
    // defending, and the corner it pinned itself in chasing a loose ball is
    // where a match gets thrown away. Near the ball this is off — down there the
    // wall is what the ball is against, and the contact is the whole point.
    const ax = me.x + me.vx * BOT_WALL_LOOK;
    const ay = me.y + me.vy * BOT_WALL_LOOK;
    if (
      reach > 130 &&
      speed > 180 &&
      ((me.vx < 0 && ax < GOAL_LINE_L + BOT_CLEARANCE) ||
        (me.vx > 0 && ax > GOAL_LINE_R - BOT_CLEARANCE) ||
        (me.vy < 0 && ay < BOT_CLEARANCE) ||
        (me.vy > 0 && ay > FIELD_H - BOT_CLEARANCE))
    ) {
      return { throttle: 0, steer, boost: false };
    }

    // Boost is the contested resource, so it is spent on a shot that is already
    // on — behind the ball, pointed at it, and square on the line, because a
    // car merely on the right side of the ball smashes it off the boards and
    // those come back across your own mouth — or on getting home when the ball
    // is running at an empty goal. Never to trundle up the pitch, and never
    // down to nothing.
    const shot =
      behind && Math.abs(delta) < BOT_SHOT_CONE && reach < BOT_SHOT_RANGE && offLine < BOT_ON_LINE;
    const scramble = defend && reach > 220 && me.boost > BOT_BOOST_KEEP * 2;
    return { throttle, steer, boost: me.boost > BOT_BOOST_KEEP && (shot || scramble) };
  },

  result(world): GameResult {
    return outcome(world);
  },

  /**
   * The guest's car is under their hands, so snapping it to a 50ms-old truth
   * twenty times a second would judder every turn. The ball, the opponent and
   * the score are the host's word — those are what the two players argue about.
   * Only the viewer's own body is held back locally, and even then it is eased
   * toward the host rather than ignored, so a bump the guest never saw still
   * lands. A big enough disagreement snaps outright.
   */
  reconcile(predicted, authoritative, viewer) {
    const server = authoritative.cars[viewer];
    const local = predicted.cars[viewer];
    if (!local || !server) return authoritative;

    const dx = server.x - local.x;
    const dy = server.y - local.y;
    const drift = Math.sqrt(dx * dx + dy * dy);
    if (drift > 90) return authoritative;

    const ease = 0.18;
    const turn = wrapAngle(server.heading - local.heading);
    const mine: SoccerCar = {
      ...server,
      x: local.x + dx * ease,
      y: local.y + dy * ease,
      heading: wrapAngle(local.heading + turn * ease),
      vx: local.vx,
      vy: local.vy,
      // The meter is spent by local input, so the local count is the honest one.
      boost: local.boost,
      boosting: local.boosting,
    };

    const cars: [SoccerCar, SoccerCar] = [authoritative.cars[0], authoritative.cars[1]];
    cars[viewer] = mine;
    return { ...authoritative, cars };
  },

  statusFor(world, viewer) {
    const done = outcome(world);
    if (done.over) {
      if (done.winner === null) return "Full time — level";
      return done.winner === viewer ? "You take the derby" : "Derby lost";
    }
    if (world.kickoffIn > 0) {
      if (world.lastGoal === null) return "Kick-off";
      return world.lastGoal === viewer ? "You scored" : "Conceded";
    }
    const mine = world.scores[viewer];
    const theirs = world.scores[viewer === 0 ? 1 : 0];
    if (mine === WIN_SCORE - 1 && mine > theirs) return "One goal from the win";
    if (theirs === WIN_SCORE - 1 && theirs > mine) return "One goal from losing it";
    return null;
  },
};
