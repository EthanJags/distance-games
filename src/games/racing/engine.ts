import type { GameResult, RealtimeGameDef, Seat } from "@/games/types";

/**
 * Circuit — a two-car sprint race round a closed loop.
 *
 * Everything here has to be bit-for-bit reproducible on both peers: the guest
 * runs this same `step` to predict between the host's snapshots. So there is no
 * clock but `dt`, no randomness beyond the server's `seed`, and no mutation of
 * the world that came in — `step` always returns a fresh one.
 *
 * The track is not stored in the world. It is derived once, at module load,
 * from a hand-authored centreline, so both peers compute the identical geometry
 * and none of it has to cross the wire twenty times a second.
 */

export const FIELD_W = 960;
export const FIELD_H = 600;

/** Laps to win, and how long the lights stay on before control unlocks. */
export const LAPS = 2;
export const COUNTDOWN_TICKS = 180;
/** How long "GO" stays up after the countdown, in ticks. */
export const GO_TICKS = 45;

export const CAR_LENGTH = 30;
export const CAR_WIDTH = 17;
/** Collision radius. Deliberately smaller than the body so nudges feel fair. */
const CAR_R = 13;

export type Vec = { x: number; y: number };

/* ------------------------------------------------------------------ *
 * Track geometry
 * ------------------------------------------------------------------ */

/**
 * The centreline's control points, in the direction of travel. Hand-placed: a
 * long bottom straight into a fast right-hand sweep, a tight left at the top
 * right, then a chicane on the top straight before the slow left onto the
 * pit-lane side.
 */
const CONTROL: readonly Vec[] = [
  { x: 170, y: 470 },
  { x: 420, y: 512 },
  { x: 672, y: 500 },
  { x: 858, y: 412 },
  { x: 882, y: 282 },
  { x: 790, y: 172 },
  { x: 650, y: 124 },
  { x: 496, y: 190 },
  { x: 336, y: 120 },
  { x: 196, y: 126 },
  { x: 92, y: 238 },
  { x: 104, y: 372 },
];

/** Straight-line steps per control segment. Ten is smooth enough to drive on. */
const SUBDIV = 10;

/** Half the tarmac width. Two cars fit side by side; three do not. */
export const TRACK_HALF_W = 44;

/** Uniform Catmull-Rom through every control point, closed into a loop. */
function buildCentreline(control: readonly Vec[], subdiv: number): Vec[] {
  const out: Vec[] = [];
  const n = control.length;
  for (let i = 0; i < n; i++) {
    const p0 = control[(i - 1 + n) % n];
    const p1 = control[i];
    const p2 = control[(i + 1) % n];
    const p3 = control[(i + 2) % n];
    for (let j = 0; j < subdiv; j++) {
      const t = j / subdiv;
      const t2 = t * t;
      const t3 = t2 * t;
      out.push({
        x:
          0.5 *
          (2 * p1.x +
            (-p0.x + p2.x) * t +
            (2 * p0.x - 5 * p1.x + 4 * p2.x - p3.x) * t2 +
            (-p0.x + 3 * p1.x - 3 * p2.x + p3.x) * t3),
        y:
          0.5 *
          (2 * p1.y +
            (-p0.y + p2.y) * t +
            (2 * p0.y - 5 * p1.y + 4 * p2.y - p3.y) * t2 +
            (-p0.y + 3 * p1.y - 3 * p2.y + p3.y) * t3),
      });
    }
  }
  return out;
}

/** The driving line, closed: the last point joins back to the first. */
export const TRACK_PATH: readonly Vec[] = buildCentreline(CONTROL, SUBDIV);

const PATH_N = TRACK_PATH.length;

/** Cumulative arc length, one entry per point plus the closing wrap. */
const ARC: readonly number[] = (() => {
  const cum: number[] = [0];
  for (let i = 0; i < PATH_N; i++) {
    const a = TRACK_PATH[i];
    const b = TRACK_PATH[(i + 1) % PATH_N];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    cum.push(cum[i] + Math.sqrt(dx * dx + dy * dy));
  }
  return cum;
})();

export const LAP_LENGTH = ARC[PATH_N];

/** Point on the centreline at a given arc length, with its unit tangent. */
function sampleArc(distance: number): { x: number; y: number; tx: number; ty: number } {
  let s = distance % LAP_LENGTH;
  if (s < 0) s += LAP_LENGTH;
  let i = 0;
  while (i < PATH_N - 1 && ARC[i + 1] <= s) i++;
  const a = TRACK_PATH[i];
  const b = TRACK_PATH[(i + 1) % PATH_N];
  const span = ARC[i + 1] - ARC[i];
  const t = span > 0 ? (s - ARC[i]) / span : 0;
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len = Math.sqrt(dx * dx + dy * dy) || 1;
  return { x: a.x + dx * t, y: a.y + dy * t, tx: dx / len, ty: dy / len };
}

/** Centreline point nearest a given arc length. */
function indexAtArc(distance: number): number {
  let best = 0;
  let bestGap = Infinity;
  for (let i = 0; i < PATH_N; i++) {
    let gap = Math.abs(ARC[i] - distance);
    if (gap > LAP_LENGTH / 2) gap = LAP_LENGTH - gap;
    if (gap < bestGap) {
      bestGap = gap;
      best = i;
    }
  }
  return best;
}

/**
 * A checkpoint: a gate across the track. `t` points down the road, `n` across
 * it. Crossing is a sign change of the along-road offset, so a car can never
 * tunnel through one however fast it is going.
 */
export type Gate = { x: number; y: number; tx: number; ty: number; nx: number; ny: number };

export const CP_COUNT = 12;
/** Gate 0 is the start/finish line: mid-way along the bottom straight. */
const START_INDEX = 13;
const START_ARC = ARC[START_INDEX];

/**
 * How far either side of the centreline a gate still counts. Wider than the
 * tarmac so a car that runs wide isn't robbed of a lap, but not so wide that
 * cutting across the infield registers.
 */
const GATE_HALF = TRACK_HALF_W + 46;

export const CHECKPOINTS: readonly Gate[] = (() => {
  const gates: Gate[] = [];
  for (let k = 0; k < CP_COUNT; k++) {
    const i = indexAtArc((START_ARC + (k * LAP_LENGTH) / CP_COUNT) % LAP_LENGTH);
    const a = TRACK_PATH[(i - 1 + PATH_N) % PATH_N];
    const b = TRACK_PATH[(i + 1) % PATH_N];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len = Math.sqrt(dx * dx + dy * dy) || 1;
    const tx = dx / len;
    const ty = dy / len;
    gates.push({ x: TRACK_PATH[i].x, y: TRACK_PATH[i].y, tx, ty, nx: -ty, ny: tx });
  }
  return gates;
})();

/** Average gate spacing — used to turn "distance to next gate" into progress. */
const CP_SPACING = LAP_LENGTH / CP_COUNT;

type Segment = { ax: number; ay: number; dx: number; dy: number; inv: number };

const SEGMENTS: readonly Segment[] = TRACK_PATH.map((a, i) => {
  const b = TRACK_PATH[(i + 1) % PATH_N];
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  return { ax: a.x, ay: a.y, dx, dy, inv: len2 > 0 ? 1 / len2 : 0 };
});

/** Distance from a point to the nearest point on the centreline. */
export function distanceToCentre(x: number, y: number): number {
  let best = Infinity;
  for (let i = 0; i < SEGMENTS.length; i++) {
    const s = SEGMENTS[i];
    let t = ((x - s.ax) * s.dx + (y - s.ay) * s.dy) * s.inv;
    if (t < 0) t = 0;
    else if (t > 1) t = 1;
    const ex = x - (s.ax + s.dx * t);
    const ey = y - (s.ay + s.dy * t);
    const d2 = ex * ex + ey * ey;
    if (d2 < best) best = d2;
  }
  return Math.sqrt(best);
}

/* ------------------------------------------------------------------ *
 * Cars
 * ------------------------------------------------------------------ */

export type RacingInput = {
  /** -1 reverse/brake … 1 full throttle. */
  throttle: number;
  /** -1 left … 1 right. */
  steer: number;
  /** Handbrake: scrubs speed and lets the back end go. */
  brake: boolean;
};

export type RacingCar = {
  x: number;
  y: number;
  /** Radians, 0 = facing +x. */
  heading: number;
  vx: number;
  vy: number;
  /** Laps completed. */
  lap: number;
  /** Index of the gate this car must cross next. Order is enforced. */
  nextCp: number;
  /** Tick this car took the flag, or -1 while still racing. */
  finishTick: number;
  /**
   * Last surface test. Carried rather than recomputed because the renderer
   * wants it every frame and `step` has already paid for it.
   */
  onTrack: boolean;
};

export type RacingWorld = {
  /** The only clock. The countdown is measured in these. */
  tick: number;
  cars: [RacingCar, RacingCar];
};

type Surface = {
  /** Forward acceleration, px/s². */
  accel: number;
  /** Linear drag; with `accel` this sets the terminal speed. */
  drag: number;
  /** How hard the tyres refuse to slide sideways, per second. */
  grip: number;
};

/** Terminal ≈ 233px/s: quick, but you can still place the car. */
const TARMAC: Surface = { accel: 210, drag: 0.9, grip: 8.5 };
/** Terminal ≈ 95px/s and loose with it. Cutting a corner never pays. */
const GRASS: Surface = { accel: 190, drag: 2.0, grip: 4.5 };

const MAX_SPEED = 235;
const REVERSE_MAX = 80;
const BRAKE_DECEL = 320;
const HANDBRAKE_DRAG = 3.0;
/** Handbrake multiplier on lateral grip — this is the whole drift mechanic. */
const HANDBRAKE_GRIP = 0.25;

const STEER_RATE = 3.1;
/** Speed at which steering reaches full authority; below it, it tapers to nil. */
const STEER_FULL_SPEED = 60;
/** Fraction of steering lost at top speed, so fast corners need braking. */
const STEER_HIGH_TRIM = 0.45;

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

/**
 * One car, one tick. Heading turns first, then the world velocity is resolved
 * onto the new axes — that is where lateral slide comes from — then the engine,
 * brakes and tyres act, and only then does the car move.
 */
function stepCar(car: RacingCar, input: RacingInput, dt: number): RacingCar {
  const throttle = clamp(input.throttle, -1, 1);
  const steer = clamp(input.steer, -1, 1);

  const onTrack = distanceToCentre(car.x, car.y) <= TRACK_HALF_W;
  const surface = onTrack ? TARMAC : GRASS;

  // --- steering ------------------------------------------------------------
  const forward0 = car.vx * Math.cos(car.heading) + car.vy * Math.sin(car.heading);
  const rolling = Math.abs(forward0);
  // A parked car cannot pirouette, and a flat-out one cannot flick.
  const authority =
    clamp(rolling / STEER_FULL_SPEED, 0, 1) * (1 - STEER_HIGH_TRIM * clamp(rolling / MAX_SPEED, 0, 1));
  // Reversing steers like reversing: the nose swings the other way.
  const sense = forward0 < 0 ? -1 : 1;
  const heading = wrapAngle(car.heading + steer * STEER_RATE * authority * sense * dt);

  const cos = Math.cos(heading);
  const sin = Math.sin(heading);
  let forward = car.vx * cos + car.vy * sin;
  let lateral = -car.vx * sin + car.vy * cos;

  // --- engine and brakes ---------------------------------------------------
  if (throttle > 0) {
    forward += surface.accel * throttle * dt;
  } else if (throttle < 0) {
    if (forward > 1) forward += BRAKE_DECEL * throttle * dt;
    else forward += surface.accel * 0.55 * throttle * dt;
  }
  if (input.brake) forward -= forward * HANDBRAKE_DRAG * dt;
  forward -= forward * surface.drag * dt;
  forward = clamp(forward, -REVERSE_MAX, MAX_SPEED);

  // --- tyres ---------------------------------------------------------------
  const grip = surface.grip * (input.brake ? HANDBRAKE_GRIP : 1);
  lateral -= lateral * clamp(grip * dt, 0, 1);

  let vx = forward * cos - lateral * sin;
  let vy = forward * sin + lateral * cos;

  // The field edge is a dead stop, not a trampoline: keeping the velocity would
  // let a car load up against the wall and ping off when it finally turns.
  let x = car.x + vx * dt;
  let y = car.y + vy * dt;
  if (x < CAR_R) {
    x = CAR_R;
    if (vx < 0) vx = 0;
  } else if (x > FIELD_W - CAR_R) {
    x = FIELD_W - CAR_R;
    if (vx > 0) vx = 0;
  }
  if (y < CAR_R) {
    y = CAR_R;
    if (vy < 0) vy = 0;
  } else if (y > FIELD_H - CAR_R) {
    y = FIELD_H - CAR_R;
    if (vy > 0) vy = 0;
  }

  return { ...car, heading, vx, vy, x, y, onTrack };
}

/**
 * Panel-to-panel contact. Both cars are separated by half the overlap each and
 * the closing speed is thrown away, so a shunt is a real cost to both drivers
 * and the maths cannot favour whichever car was stepped first.
 */
function resolveContact(a: RacingCar, b: RacingCar): void {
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
  const impulse = closing * 0.65;
  a.vx += nx * impulse;
  a.vy += ny * impulse;
  b.vx -= nx * impulse;
  b.vy -= ny * impulse;
}

/**
 * Gate logic. A car only ever tests against the one gate it owes, so the lap
 * cannot be shortened: reversing back over the line fails the sign test, and
 * driving across the infield fails the width test.
 */
function crossGate(car: RacingCar, fromX: number, fromY: number, tick: number): RacingCar {
  const gate = CHECKPOINTS[car.nextCp];
  const before = (fromX - gate.x) * gate.tx + (fromY - gate.y) * gate.ty;
  const after = (car.x - gate.x) * gate.tx + (car.y - gate.y) * gate.ty;
  if (before >= 0 || after < 0) return car;

  const across = (car.x - gate.x) * gate.nx + (car.y - gate.y) * gate.ny;
  if (across < -GATE_HALF || across > GATE_HALF) return car;

  if (car.nextCp !== 0) return { ...car, nextCp: (car.nextCp + 1) % CP_COUNT };

  // Gate 0 is the line, and reaching it means every other gate is already done.
  const lap = car.lap + 1;
  return { ...car, lap, nextCp: 1, finishTick: lap >= LAPS ? tick : car.finishTick };
}

/* ------------------------------------------------------------------ *
 * Readouts
 * ------------------------------------------------------------------ */

/** Gates cleared plus a fraction toward the next: a total order over the field. */
export function racingProgress(car: RacingCar): number {
  const cleared = car.lap * CP_COUNT + ((car.nextCp - 1 + CP_COUNT) % CP_COUNT);
  const gate = CHECKPOINTS[car.nextCp];
  const dx = gate.x - car.x;
  const dy = gate.y - car.y;
  const toGo = Math.sqrt(dx * dx + dy * dy);
  return cleared + 1 - clamp(toGo / CP_SPACING, 0, 1);
}

/** Who is ahead on the road right now, or null when they are level. */
export function leader(world: RacingWorld): Seat | null {
  const a = racingProgress(world.cars[0]);
  const b = racingProgress(world.cars[1]);
  if (Math.abs(a - b) < 0.0001) return null;
  return a > b ? 0 : 1;
}

/** Lap number to show, 1-based and clamped to the race distance. */
export function displayLap(car: RacingCar): number {
  return Math.min(car.lap + 1, LAPS);
}

/** Ticks until the lights go out; 0 once the race is live. */
export function countdownTicks(world: RacingWorld): number {
  return Math.max(0, COUNTDOWN_TICKS - world.tick);
}

/* ------------------------------------------------------------------ *
 * The autopilot
 * ------------------------------------------------------------------ */

/**
 * Ticks between reads of the road. In between, the bot steers off where the car
 * *was*, which is what stops the wheel being unnaturally still: the line drifts
 * a few pixels either way instead of tracing the same arc every lap. Unlike the
 * pong returner it is not what makes this beatable — measured against the same
 * driver with a perfectly fresh picture it is worth five ticks over two laps.
 * The pace it gives away in the corners is the real handicap.
 */
const BOT_REACT = 5;
/** Look-ahead along the centreline: points at a standstill, plus per px/s. */
const BOT_LOOK = 5;
const BOT_LOOK_GAIN = 0.03;
/** Length of each leg used to measure the bend ahead, in path points. */
const BOT_ARC = 6;
/** Speed given up per radian of bend ahead. It lifts early, not optimally. */
const BOT_LIFT = 150;
/** Slowest it will ask for. Below this it is crawling, not cornering. */
const BOT_MIN_SPEED = 96;
/** How far inside the centreline it clips an apex. Well within the tarmac. */
const BOT_APEX = 22;
/** Lateral wander, px. Nothing about the line should repeat exactly. */
const BOT_WANDER = 8;
const BOT_STEER_GAIN = 2.3;
/** Below this the car is manoeuvring, not driving, and the rules change. */
const BOT_CRAWL = 40;
/** Range at which it notices a car it is about to run into the back of. */
const BOT_TRAFFIC = 62;

/**
 * Nearest centreline point. A full sweep of the 120-point path rather than a
 * local search: it costs a fraction of a microsecond and it cannot get lost
 * after a shunt spins the car round.
 */
function nearestPathIndex(x: number, y: number): number {
  let best = 0;
  let bestD = Infinity;
  for (let i = 0; i < PATH_N; i++) {
    const dx = TRACK_PATH[i].x - x;
    const dy = TRACK_PATH[i].y - y;
    const d = dx * dx + dy * dy;
    if (d < bestD) {
      bestD = d;
      best = i;
    }
  }
  return best;
}

/* ------------------------------------------------------------------ *
 * The game
 * ------------------------------------------------------------------ */

const IDLE: RacingInput = { throttle: 0, steer: 0, brake: false };

/** Both grid slots sit square behind the line, level with each other. */
const GRID_BACK = 46;
const GRID_OFFSET = 24;

function gridCar(side: -1 | 1): RacingCar {
  const anchor = sampleArc(START_ARC - GRID_BACK);
  const nx = -anchor.ty;
  const ny = anchor.tx;
  return {
    x: anchor.x + nx * GRID_OFFSET * side,
    y: anchor.y + ny * GRID_OFFSET * side,
    heading: Math.atan2(anchor.ty, anchor.tx),
    vx: 0,
    vy: 0,
    lap: 0,
    // Gate 0 is under their wheels; the first gate they owe is the next one.
    nextCp: 1,
    finishTick: -1,
    onTrack: true,
  };
}

export const racing: RealtimeGameDef<RacingWorld, RacingInput> = {
  kind: "realtime",
  id: "racing",
  name: "Circuit",
  tagline: "Two cars, two laps",
  blurb:
    "A top-down sprint round a closed circuit. Brake for the tight stuff, keep two wheels on the tarmac, and take the flag first — cutting the corners only loses you grip.",
  estMinutes: 6,

  dt: 1 / 60,
  width: FIELD_W,
  height: FIELD_H,

  createWorld(seed) {
    // The seed does one job: it decides who gets the inside line off the grid,
    // so a rematch isn't a replay of the same start.
    const inside = (seed >>> 3) % 2 === 0 ? 1 : -1;
    return {
      tick: 0,
      cars: [gridCar(inside === 1 ? -1 : 1), gridCar(inside === 1 ? 1 : -1)],
    };
  },

  emptyInput() {
    return { throttle: 0, steer: 0, brake: false };
  },

  step(world, inputs, dt) {
    // The flag freezes the world. The room resets it, not us.
    if (world.cars[0].finishTick >= 0 || world.cars[1].finishTick >= 0) return world;

    const tick = world.tick + 1;
    const live = tick > COUNTDOWN_TICKS;

    // Everything below builds fresh cars, so it may be mutated freely — the
    // world we were handed is never touched.
    const moved: RacingCar[] = [];
    for (let seat = 0; seat < 2; seat++) {
      const input = live ? (inputs[seat] ?? IDLE) : IDLE;
      moved.push(stepCar(world.cars[seat], input, dt));
    }

    // Contact settles before the gates are read, so a shove across the line
    // still counts rather than stranding a car one checkpoint short.
    resolveContact(moved[0], moved[1]);

    const a = crossGate(moved[0], world.cars[0].x, world.cars[0].y, tick);
    const b = crossGate(moved[1], world.cars[1].x, world.cars[1].y, tick);
    return { tick, cars: [a, b] };
  },

  /**
   * A driver, not a lap-time solver.
   *
   * It reads the road a few points ahead, asks for a speed the bend ahead can
   * take, and leans on the apex — the shape of a competent lap, and it never
   * puts a wheel on the grass. What it does not do is drive the quick one. It
   * lifts a corner earlier than it has to, and it lifts again on the way out
   * while the wheel is still crossed up, the way someone not quite sure of the
   * corner does. That costs it about a tenth: two laps take it 27.8s against
   * 25.2s for the same line driven properly, and closing that gap by braking
   * later through the two fast sweeps is exactly how a human beats it.
   */
  bot(world, seat, tick) {
    const car = world.cars[seat];
    // The lights hold everyone; `step` forces IDLE anyway, so this is free.
    if (!car || world.tick < COUNTDOWN_TICKS || car.finishTick >= 0) return IDLE;

    const speed = Math.sqrt(car.vx * car.vx + car.vy * car.vy);
    // Sense the car where it was at the last read, not where it is now.
    const stale = (tick % BOT_REACT) / 60;
    const near = nearestPathIndex(car.x - car.vx * stale, car.y - car.vy * stale);

    // Look further up the road the faster it is going, and measure the bend
    // over two legs from there: that is the corner it has to be ready for.
    const look = BOT_LOOK + Math.floor(speed * BOT_LOOK_GAIN);
    const p = TRACK_PATH[(near + look) % PATH_N];
    const q = TRACK_PATH[(near + look + BOT_ARC) % PATH_N];
    const r = TRACK_PATH[(near + look + 2 * BOT_ARC) % PATH_N];
    const bend = wrapAngle(Math.atan2(r.y - q.y, r.x - q.x) - Math.atan2(q.y - p.y, q.x - p.x));

    let aimX: number;
    let aimY: number;
    let target: number;
    if (!car.onTrack) {
      // On the grass nothing else matters: get back on the tarmac. The surface
      // is slow enough that it needs no speed limit of its own.
      const home = TRACK_PATH[(near + 3) % PATH_N];
      aimX = home.x;
      aimY = home.y;
      target = MAX_SPEED;
    } else {
      // Offset across the road: into the corner for the apex, plus a slow
      // triangle wave so no two laps trace the same line, phased by seat so
      // two autopilots don't drive as one car.
      const tx = q.x - p.x;
      const ty = q.y - p.y;
      const tlen = Math.sqrt(tx * tx + ty * ty) || 1;
      const wander = Math.abs((((tick + seat * 97) % 150) / 75) - 1) * 2 - 1;
      let off = clamp(bend * 3, -1, 1) * BOT_APEX + wander * BOT_WANDER;

      // Traffic: shuffle the aim away from a car sitting right in front rather
      // than driving into the back of it. Both are then off their own line,
      // which is what makes a pass happen at all.
      for (let i = 0; i < world.cars.length; i++) {
        if (i === seat) continue;
        const them = world.cars[i];
        const gx = them.x - car.x;
        const gy = them.y - car.y;
        const gap = Math.sqrt(gx * gx + gy * gy);
        if (gap > BOT_TRAFFIC) continue;
        if (gx * Math.cos(car.heading) + gy * Math.sin(car.heading) < gap * 0.5) continue;
        const side = gx * -ty + gy * tx < 0 ? 1 : -1;
        off += side * TRACK_HALF_W * 0.7;
      }

      off = clamp(off, -TRACK_HALF_W * 0.8, TRACK_HALF_W * 0.8);
      aimX = p.x + (-ty / tlen) * off;
      aimY = p.y + (tx / tlen) * off;
      target = clamp(MAX_SPEED - BOT_LIFT * Math.abs(bend), BOT_MIN_SPEED, MAX_SPEED);
    }

    const delta = wrapAngle(Math.atan2(aimY - car.y, aimX - car.x) - car.heading);
    const steer = clamp(delta * BOT_STEER_GAIN, -1, 1);

    // Stopped and pointing the wrong way — spun by a shunt, or nose-in on the
    // grass. Back up and drag it forward again on a beat, which is a three
    // point turn: reversing flips the steering sense, so with the input flipped
    // too both halves swing the nose the same way. The beat is the point.
    // Deciding afresh every tick left it rocking on the spot for two minutes,
    // never carrying enough speed for the steering to bite.
    if (speed < BOT_CRAWL && Math.abs(delta) > 1.2) {
      return (tick + seat * 37) % 96 < 48
        ? { throttle: -1, steer: -steer, brake: false }
        : { throttle: 1, steer, brake: false };
    }

    let throttle = 1;
    let brake = false;
    if (speed > target * 1.15) {
      throttle = -1;
      // The handbrake is for the one hairpin it has arrived at hopelessly quick.
      brake = speed > target * 1.45 && Math.abs(delta) > 0.7;
    } else if (speed > target) {
      throttle = 0.25;
    } else if (Math.abs(steer) > 0.6 && speed > BOT_CRAWL) {
      // Feeding the power back in with the wheel still crossed up: this is the
      // untidy exit, and it is deliberate. It is off at walking pace, where
      // lifting only means never getting going again.
      throttle = 0.6;
    }
    return { throttle, steer, brake };
  },

  result(world): GameResult {
    const [a, b] = world.cars;
    if (a.finishTick < 0 && b.finishTick < 0) return { over: false };
    if (a.finishTick >= 0 && b.finishTick >= 0) {
      if (a.finishTick === b.finishTick) return { over: true, winner: null };
      return { over: true, winner: a.finishTick < b.finishTick ? 0 : 1 };
    }
    return { over: true, winner: a.finishTick >= 0 ? 0 : 1 };
  },

  /**
   * The guest steers its own car, so snapping it to a 50ms-old truth twenty
   * times a second would judder every corner. Laps, gates and the finish stay
   * the host's word for both cars; only the viewer's own body is held back
   * locally, and even then it is eased toward the host rather than ignored —
   * a big enough disagreement (a shunt the guest never saw) still snaps.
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
    const mine: RacingCar = {
      ...server,
      x: local.x + dx * ease,
      y: local.y + dy * ease,
      heading: wrapAngle(local.heading + turn * ease),
      vx: local.vx,
      vy: local.vy,
      onTrack: local.onTrack,
    };

    const cars: [RacingCar, RacingCar] = [authoritative.cars[0], authoritative.cars[1]];
    cars[viewer] = mine;
    return { ...authoritative, cars };
  },

  statusFor(world, viewer) {
    const me = world.cars[viewer];
    if (me.finishTick >= 0) return "Chequered flag";
    if (world.tick <= COUNTDOWN_TICKS) return "Lights out in a moment";
    return `Lap ${displayLap(me)} of ${LAPS}`;
  },
};
