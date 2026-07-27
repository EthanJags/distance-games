import type { GameResult, PlayerIndex, RealtimeGameDef, Seat } from "@/games/types";

/* ------------------------------------------------------------------ *
 * Tanks — a top-down arena brawl for two, three or four crews.
 *
 * The whole game is the ricochet: shells are fast, cheap to fire, and
 * bounce twice before they die, so the arena's blocks are cover and
 * bank shots in equal measure. A shell that has bounced will happily
 * kill the tank that fired it.
 *
 * Two seats is the duel it has always been, down to the mirrored arena.
 * Three and four are a free-for-all: last hull standing takes it, and
 * a wreck sits out the rest of the match while the others fight on.
 *
 * Everything here is pure: no Math.random, no clock, no module state
 * that changes. Both peers run `step` on their own machine sixty times
 * a second, so any drift is a bug that compounds. Timers are integer
 * tick counters in the world, shell ids come from a counter in the
 * world, and the arena layout is rolled from the world's xorshift.
 * ------------------------------------------------------------------ */

/* ---------------------------------- field ---------------------------------- */

export const FIELD_W = 900;
export const FIELD_H = 620;

/** Thickness of the arena's outer wall. Shells bounce off its inner face. */
export const WALL = 16;

export type Rect = { x: number; y: number; w: number; h: number };

/**
 * The four outer walls. Kept edge-to-edge rather than overlapping so a shell
 * running along one face can't be claimed by two rects at once — the corners
 * are the only place they touch, and a double reflection there is correct.
 */
export const WALLS: readonly Rect[] = [
  { x: 0, y: 0, w: FIELD_W, h: WALL },
  { x: 0, y: FIELD_H - WALL, w: FIELD_W, h: WALL },
  { x: 0, y: WALL, w: WALL, h: FIELD_H - WALL * 2 },
  { x: FIELD_W - WALL, y: WALL, w: WALL, h: FIELD_H - WALL * 2 },
];

const CX = FIELD_W / 2;
const CY = FIELD_H / 2;

export type Spawn = { x: number; y: number; hull: number };

/** Seat 0 starts on the left facing in, seat 1 on the right facing back. */
export const SPAWNS: readonly Spawn[] = [
  { x: 92, y: FIELD_H / 2, hull: 0 },
  { x: FIELD_W - 92, y: FIELD_H / 2, hull: Math.PI },
];

/** sin 60°, written out so three-seat geometry never touches a trig call. */
const SIN60 = 0.8660254037844386;
/** Radius of the three-seat ring. Every hull is this far from the centre. */
const RING_3 = 250;

/**
 * Three seats sit on the corners of an equilateral triangle about the centre:
 * every pair is the same distance apart, every hull the same distance from the
 * middle, and each one starts pointed at it. Seat 0 keeps the left-hand berth
 * it has in the duel.
 */
const SPAWNS_3: readonly Spawn[] = [
  { x: CX - RING_3, y: CY, hull: 0 },
  { x: CX + RING_3 / 2, y: CY - RING_3 * SIN60, hull: (Math.PI * 2) / 3 },
  { x: CX + RING_3 / 2, y: CY + RING_3 * SIN60, hull: (-Math.PI * 2) / 3 },
];

/**
 * Four seats take a corner each, mirrored about both centre lines — so every
 * berth is congruent to every other, the same way the duel's two halves are.
 * Each hull starts on the diagonal, looking into the middle.
 */
const SPAWNS_4: readonly Spawn[] = [
  { x: 118, y: 128, hull: Math.PI / 4 },
  { x: FIELD_W - 118, y: 128, hull: (Math.PI * 3) / 4 },
  { x: 118, y: FIELD_H - 128, hull: -Math.PI / 4 },
  { x: FIELD_W - 118, y: FIELD_H - 128, hull: (-Math.PI * 3) / 4 },
];

/** Seat counts this game accepts. Anything else is read as the duel. */
export function seatCount(playerCount: number | undefined): number {
  return playerCount === 3 || playerCount === 4 ? playerCount : 2;
}

/** Where each hull starts, for a match of `playerCount` seats. */
export function spawnsFor(playerCount: number | undefined): readonly Spawn[] {
  const count = seatCount(playerCount);
  return count === 3 ? SPAWNS_3 : count === 4 ? SPAWNS_4 : SPAWNS;
}

/* -------------------------------- constants -------------------------------- */

export const MAX_LIVES = 3;
/** Half-width of the hull's collision box. The drawn hull is a little longer. */
export const TANK_R = 13;
export const SHELL_R = 4;

/** Three minutes. A stalemate has to end somewhere, and it ends here. */
export const MATCH_TICKS = 60 * 60 * 3;
export const RESPAWN_TICKS = 100;
export const INVULN_TICKS = 72;
/** Ticks between shots — slow enough that a miss is a real cost. */
export const RELOAD_TICKS = 66;

const DRIVE_FWD = 148;
const DRIVE_REV = 92;
/** How fast the tracks reach their commanded speed, units/sec². */
const DRIVE_ACCEL = 620;
const HULL_TURN = 2.3;
/** Turret traverse, rad/sec. Fast, but not a flick shot. */
const TURRET_SLEW = 4.6;

const SHELL_SPEED = 620;
/** Contacts allowed before the shell burns out. The third kills it. */
const MAX_BOUNCES = 2;
const SHELL_LIFE = 260;
/** Muzzle stand-off, from hull centre along the turret. */
const MUZZLE = 24;

const HIT_R = TANK_R + SHELL_R;
const MAX_SPARKS = 90;

/* ---------------------------------- types ---------------------------------- */

/**
 * The hull and the turret are steered separately: keys turn and drive the hull,
 * the pointer bears the turret. `aim` is an absolute bearing rather than a
 * rotation rate so the mouse and the keyboard fallback can both produce it —
 * the stage integrates keys into a bearing and sends the same field either way.
 */
export type TanksInput = {
  /** -1 turns the hull anticlockwise, +1 clockwise. */
  turn: number;
  /** -1 reverse, +1 forward. */
  drive: number;
  /** Absolute turret bearing in radians, or null to hold the current one. */
  aim: number | null;
  fire: boolean;
};

export type Tank = {
  /** Hull centre. */
  x: number;
  y: number;
  /** Hull bearing, radians. 0 points along +x. */
  hull: number;
  /** Turret bearing, absolute. Slews toward the input's aim, never snaps. */
  turret: number;
  /** Along-hull speed, units/sec. Negative is reverse. */
  speed: number;
  lives: number;
  kills: number;
  /** Ticks until the gun is loaded. */
  reload: number;
  /** Ticks until this tank returns. Greater than zero means destroyed. */
  respawn: number;
  /** Ticks of spawn protection left. */
  invuln: number;
};

export type Shell = {
  id: number;
  x: number;
  y: number;
  vx: number;
  vy: number;
  owner: PlayerIndex;
  /** Walls struck so far. A shell is only dangerous to its owner past zero. */
  bounces: number;
  /** Ticks before it burns out on its own. */
  life: number;
};

/** Cosmetic impact debris. Deterministic — driven by the world's PRNG. */
export type Spark = { x: number; y: number; vx: number; vy: number; life: number };

export type TanksWorld = {
  tick: number;
  /** xorshift32 state. Never zero. */
  rng: number;
  nextShellId: number;
  /** Rolled from the seed in `createWorld`, then never changed. */
  obstacles: Rect[];
  /** One per seat. Its length is the match's seat count — nothing else stores it. */
  tanks: Tank[];
  shells: Shell[];
  sparks: Spark[];
  over: boolean;
  winner: PlayerIndex | null;
};

/* ---------------------------------- prng ----------------------------------- */

function nextRng(state: number): number {
  let x = state | 0;
  x ^= x << 13;
  x |= 0;
  x ^= x >>> 17;
  x ^= x << 5;
  return x | 0;
}

function unit(state: number): number {
  return (state >>> 0) / 4294967296;
}

/* -------------------------------- geometry --------------------------------- */

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

/** Folds an angle back into (-π, π] so turret deltas take the short way round. */
function wrap(a: number): number {
  let x = a;
  while (x > Math.PI) x -= Math.PI * 2;
  while (x <= -Math.PI) x += Math.PI * 2;
  return x;
}

/** Rejects a garbage axis value from the wire without desyncing the tick. */
function axis(v: number | undefined): number {
  return typeof v === "number" && Number.isFinite(v) ? clamp(v, -1, 1) : 0;
}

function boxHits(x: number, y: number, s: Rect): boolean {
  return x - TANK_R < s.x + s.w && x + TANK_R > s.x && y - TANK_R < s.y + s.h && y + TANK_R > s.y;
}

/* --------------------------------- the arena -------------------------------- */

type Roll = (lo: number, hi: number) => number;
type Coin = () => boolean;

/** Unit vectors from the centre to the three berths. */
const DIR_3: readonly (readonly [number, number])[] = [
  [-1, 0],
  [0.5, -SIN60],
  [0.5, SIN60],
];

/** The same three, turned 30°: a second orbit, offset from the berths. */
const DIR_3_OFF: readonly (readonly [number, number])[] = [
  [-SIN60, -0.5],
  [SIN60, -0.5],
  [0, 1],
];

/**
 * Three seats. Every block is a square placed by bearing and radius, and the
 * bearings come in threes 120° apart, so each crew pulls out of its berth into
 * the same geometry: a shield ahead of it, and a block on the rim in each of the
 * two gaps to its neighbours.
 */
function triangleArena(roll: Roll, coin: Coin): Rect[] {
  const obstacles: Rect[] = [];
  const block = (dx: number, dy: number, radius: number, side: number) => {
    obstacles.push({
      x: Math.round(CX + dx * radius - side / 2),
      y: Math.round(CY + dy * radius - side / 2),
      w: side,
      h: side,
    });
  };

  const shieldR = roll(112, 152);
  const shieldS = roll(46, 66);
  const flankR = roll(196, 238);
  const flankS = roll(52, 76);
  // A berth's shield sits on its own bearing; the rim blocks sit on the
  // opposite one, which is exactly the gap between the other two berths.
  for (const [dx, dy] of DIR_3) {
    block(dx, dy, shieldR, shieldS);
    block(-dx, -dy, flankR, flankS);
  }

  // A third orbit, 30° off the berths, so the ground between the shields isn't
  // a bare run. Turned the same way for all three, which keeps the whole
  // layout a single 120° rotation of itself.
  const wingR = roll(150, 195);
  const wingS = roll(40, 60);
  for (const [dx, dy] of DIR_3_OFF) block(dx, dy, wingR, wingS);

  // The middle is either open ground or a hub, equidistant from all three.
  if (coin()) {
    const side = roll(58, 92);
    obstacles.push({ x: CX - side / 2, y: CY - side / 2, w: side, h: side });
  }
  return obstacles;
}

/**
 * Four seats. A motif is rolled for the top-left quarter and reflected into the
 * other three, so the arena is mirrored about both centre lines — the duel's
 * fairness argument, run twice.
 */
function quarteredArena(roll: Roll, coin: Coin): Rect[] {
  const quarter: Rect[] = [];

  // A pillar between the berth and the middle, and a bar across its inner
  // corner: an L of cover with a lane past either end of it.
  const pillarX = roll(196, 246);
  const pillarY = roll(62, 110);
  const pillarH = roll(96, 150);
  quarter.push({ x: pillarX, y: pillarY, w: 26, h: pillarH });

  const barX = roll(92, 146);
  const barY = roll(198, 238);
  const barW = roll(76, 116);
  quarter.push({ x: barX, y: barY, w: barW, h: 26 });

  const obstacles: Rect[] = [];
  for (const r of quarter) {
    const mx = FIELD_W - r.x - r.w;
    const my = FIELD_H - r.y - r.h;
    obstacles.push(r);
    obstacles.push({ x: mx, y: r.y, w: r.w, h: r.h });
    obstacles.push({ x: r.x, y: my, w: r.w, h: r.h });
    obstacles.push({ x: mx, y: my, w: r.w, h: r.h });
  }

  // The middle is a cross or a ring of four. Both are unchanged by either
  // mirror, so neither quarter can claim it.
  if (coin()) {
    // A cross, built as three rects that meet rather than two that overlap —
    // a shell inside two solids at once would spend both its bounces there.
    const spineH = roll(150, 230);
    const spineW = roll(150, 230);
    const arm = spineH / 2 - 13;
    obstacles.push({ x: CX - spineW / 2, y: CY - 13, w: spineW, h: 26 });
    obstacles.push({ x: CX - 13, y: CY - 13 - arm, w: 26, h: arm });
    obstacles.push({ x: CX - 13, y: CY + 13, w: 26, h: arm });
  } else {
    const gap = roll(34, 62);
    const side = roll(46, 74);
    for (const sx of [-1, 1]) {
      for (const sy of [-1, 1]) {
        obstacles.push({
          x: sx < 0 ? CX - gap - side : CX + gap,
          y: sy < 0 ? CY - gap - side : CY + gap,
          w: side,
          h: side,
        });
      }
    }
  }
  return obstacles;
}

/**
 * Rolls the block layout for the seat count the match holds.
 *
 * Fairness is symmetry, and which symmetry is available depends on the seats.
 * Two and four seats get mirrors — reflecting an axis-aligned rect leaves it
 * axis-aligned, so every berth is exactly congruent to every other. Three
 * cannot: a rect turned 120° is no longer axis-aligned, and this engine's
 * collision is boxes all the way down. So three seats get the closest thing —
 * the *positions* laid out with exact three-fold rotation about the centre, and
 * every block a square, which is the least directional shape a box can be. What
 * is left over is a square's own 30° of twist relative to each seat's line of
 * approach, and the outer wall being a rectangle rather than a circle.
 *
 * In every layout the blocks stay clear of the spawn berths — the variety is in
 * where the cover sits, not in whether you can get out of the box.
 */
function makeArena(seed: number, playerCount: number): { rng: number; obstacles: Rect[] } {
  let rng = seed;
  const roll = (lo: number, hi: number) => {
    rng = nextRng(rng);
    return Math.round(lo + unit(rng) * (hi - lo));
  };
  const coin = () => {
    rng = nextRng(rng);
    return unit(rng) < 0.5;
  };

  if (playerCount === 3) {
    const obstacles = triangleArena(roll, coin);
    return { rng, obstacles };
  }
  if (playerCount === 4) {
    const obstacles = quarteredArena(roll, coin);
    return { rng, obstacles };
  }

  const half: Rect[] = [];

  // Two pillars guarding the flanks, rolled independently so the arena isn't
  // symmetric top-to-bottom as well — that would make it a mirror maze.
  const upperH = roll(90, 150);
  half.push({ x: roll(200, 260), y: roll(70, 130), w: 26, h: upperH });
  const lowerH = roll(90, 150);
  half.push({ x: roll(200, 260), y: FIELD_H - roll(70, 130) - lowerH, w: 26, h: lowerH });

  // A bar across the approach lane, the thing you bank shots off.
  half.push({ x: roll(290, 320), y: FIELD_H / 2 - 13, w: roll(70, 100), h: 26 });

  const obstacles: Rect[] = [];
  for (const r of half) {
    obstacles.push(r);
    obstacles.push({ x: FIELD_W - r.x - r.w, y: r.y, w: r.w, h: r.h });
  }

  // The centre is either one long spine or a gate with a hole in the middle.
  rng = nextRng(rng);
  if (unit(rng) < 0.5) {
    const h = roll(160, 250);
    obstacles.push({ x: FIELD_W / 2 - 13, y: FIELD_H / 2 - h / 2, w: 26, h });
  } else {
    const gap = roll(40, 90);
    const h = roll(130, 190);
    obstacles.push({ x: FIELD_W / 2 - 13, y: WALL + gap, w: 26, h });
    obstacles.push({ x: FIELD_W / 2 - 13, y: FIELD_H - WALL - gap - h, w: 26, h });
  }

  return { rng, obstacles };
}

function makeTank(spawn: Spawn): Tank {
  return {
    x: spawn.x,
    y: spawn.y,
    hull: spawn.hull,
    turret: spawn.hull,
    speed: 0,
    lives: MAX_LIVES,
    kills: 0,
    reload: 0,
    respawn: 0,
    invuln: INVULN_TICKS,
  };
}

/* ------------------------------- tank update -------------------------------- */

function stepTank(t0: Tank, spawn: Spawn, input: TanksInput, solids: Rect[], dt: number): Tank {
  // Out of hulls: a wreck. It never drives, fires or returns again, and the
  // free-for-all carries on around it. In a duel this branch is unreachable —
  // the match is already over on the tick a seat runs out.
  if (t0.lives <= 0) return { ...t0 };

  const t: Tank = { ...t0 };

  if (t.reload > 0) t.reload -= 1;
  if (t.invuln > 0) t.invuln -= 1;

  if (t.respawn > 0) {
    t.respawn -= 1;
    t.speed = 0;
    if (t.respawn === 0) {
      t.x = spawn.x;
      t.y = spawn.y;
      t.hull = spawn.hull;
      t.turret = spawn.hull;
      t.invuln = INVULN_TICKS;
      t.reload = 0;
    }
    return t;
  }

  t.hull = wrap(t.hull + axis(input?.turn) * HULL_TURN * dt);

  // The turret traverses toward the requested bearing at a fixed rate. Holding
  // (`aim: null`) is what a stage sends before the pointer has ever moved.
  const aim = input?.aim;
  if (typeof aim === "number" && Number.isFinite(aim)) {
    const delta = wrap(aim - t.turret);
    const step = TURRET_SLEW * dt;
    t.turret = wrap(t.turret + clamp(delta, -step, step));
  }

  const drive = axis(input?.drive);
  const want = drive * (drive >= 0 ? DRIVE_FWD : DRIVE_REV);
  const pull = DRIVE_ACCEL * dt;
  if (t.speed < want) t.speed = Math.min(want, t.speed + pull);
  else if (t.speed > want) t.speed = Math.max(want, t.speed - pull);

  // Axes resolved separately, so a hull scraping a block slides along it rather
  // than catching. Speed survives the contact — only the position is corrected.
  const mvx = Math.cos(t.hull) * t.speed;
  const mvy = Math.sin(t.hull) * t.speed;

  t.x += mvx * dt;
  for (const s of solids) {
    if (!boxHits(t.x, t.y, s)) continue;
    if (mvx > 0) t.x = s.x - TANK_R;
    else if (mvx < 0) t.x = s.x + s.w + TANK_R;
  }

  t.y += mvy * dt;
  for (const s of solids) {
    if (!boxHits(t.x, t.y, s)) continue;
    if (mvy > 0) t.y = s.y - TANK_R;
    else if (mvy < 0) t.y = s.y + s.h + TANK_R;
  }

  t.x = clamp(t.x, TANK_R, FIELD_W - TANK_R);
  t.y = clamp(t.y, TANK_R, FIELD_H - TANK_R);

  return t;
}

/* --------------------------------- ricochet --------------------------------- */

/**
 * Reflects a shell off the first solid it has moved into, and returns whether
 * anything was struck. `px, py` is where the shell was before this substep.
 *
 * Which face it crossed is the whole question: if the shell was already inside
 * the block's x-span it must have come through a horizontal face, and vice
 * versa. Through a corner neither span held it, so the shallower penetration
 * decides. The position is mirrored back across the face rather than merely
 * clamped, so a shell can never end a substep sitting inside a wall.
 */
function ricochet(b: Shell, px: number, py: number, solids: Rect[]): boolean {
  for (const s of solids) {
    const x0 = s.x - SHELL_R;
    const x1 = s.x + s.w + SHELL_R;
    const y0 = s.y - SHELL_R;
    const y1 = s.y + s.h + SHELL_R;
    if (b.x <= x0 || b.x >= x1 || b.y <= y0 || b.y >= y1) continue;

    const wasInX = px > x0 && px < x1;
    const wasInY = py > y0 && py < y1;

    let onX: boolean;
    if (wasInX && !wasInY) onX = false;
    else if (wasInY && !wasInX) onX = true;
    else {
      const depthX = b.vx > 0 ? b.x - x0 : x1 - b.x;
      const depthY = b.vy > 0 ? b.y - y0 : y1 - b.y;
      onX = depthX < depthY;
    }

    if (onX) {
      b.x = b.vx > 0 ? x0 - (b.x - x0) : x1 + (x1 - b.x);
      b.vx = -b.vx;
    } else {
      b.y = b.vy > 0 ? y0 - (b.y - y0) : y1 + (y1 - b.y);
      b.vy = -b.vy;
    }
    return true;
  }
  return false;
}

/* ------------------------------------ bot ----------------------------------- */

/** Inside this the bot backs off; outside `BOT_FAR` it closes. Between, it circles. */
const BOT_NEAR = 165;
const BOT_FAR = 290;
/** How well the gun has to be laid before it will pull. The slew earns this. */
const BOT_AIM_TOL = 0.05;
/** How much of the mark's travel it leads. Deliberately not a solved intercept. */
const BOT_LEAD = 0.55;
/** A shell further off than this is not reacted to — it sees them late. */
const BOT_THREAT_RANGE = 200;
/** Deflections tried when the course is fouled, nearest to the course first. */
const BOT_SWINGS = [0, 0.55, 1.15, 1.8, 2.5] as const;
/** Run lengths the course is scored over. Longest first — that's the score. */
const BOT_RUNS = [190, 120, 60] as const;

/**
 * How far a hull could run on this heading before something is in the way.
 *
 * Scored rather than probed: a probe that only answers "blocked" leaves a hull
 * jittering in front of a block, picking a way round and immediately changing
 * its mind, because nothing in a per-tick bot remembers the last answer.
 */
function botClearRun(world: TanksWorld, x: number, y: number, a: number): number {
  const dx = Math.cos(a);
  const dy = Math.sin(a);
  for (const run of BOT_RUNS) {
    const ex = x + dx * run;
    const ey = y + dy * run;
    if (
      !botSegmentBlocked(x, y, ex, ey, WALLS, TANK_R) &&
      !botSegmentBlocked(x, y, ex, ey, world.obstacles, TANK_R)
    ) {
      return run;
    }
  }
  return 0;
}

/**
 * Slab test: does the segment cross any of these rects, grown by `pad`?
 *
 * This is the whole of the bot's fire discipline — a shell that meets a block
 * before it meets the mark comes back bounced, and a bounced shell kills the
 * crew that fired it.
 */
function botSegmentBlocked(
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  solids: readonly Rect[],
  pad: number
): boolean {
  const dx = x1 - x0;
  const dy = y1 - y0;
  for (const s of solids) {
    const sx0 = s.x - pad;
    const sx1 = s.x + s.w + pad;
    const sy0 = s.y - pad;
    const sy1 = s.y + s.h + pad;
    let t0 = 0;
    let t1 = 1;
    if (dx === 0) {
      if (x0 <= sx0 || x0 >= sx1) continue;
    } else {
      let a = (sx0 - x0) / dx;
      let b = (sx1 - x0) / dx;
      if (a > b) {
        const swap = a;
        a = b;
        b = swap;
      }
      if (a > t0) t0 = a;
      if (b < t1) t1 = b;
      if (t0 >= t1) continue;
    }
    if (dy === 0) {
      if (y0 <= sy0 || y0 >= sy1) continue;
    } else {
      let a = (sy0 - y0) / dy;
      let b = (sy1 - y0) / dy;
      if (a > b) {
        const swap = a;
        a = b;
        b = swap;
      }
      if (a > t0) t0 = a;
      if (b < t1) t1 = b;
      if (t0 >= t1) continue;
    }
    return true;
  }
  return false;
}

/* --------------------------------- the def ---------------------------------- */

export const tanks: RealtimeGameDef<TanksWorld, TanksInput> = {
  kind: "realtime",
  id: "tanks",
  name: "Tanks",
  tagline: "Bank it off the wall",
  blurb:
    "A top-down free-for-all in a walled arena, two to four crews. Drive the hull, aim the turret where you like, and fire shells that ricochet twice — including back into you. Three lives each, last hull standing.",
  estMinutes: 6,
  seats: [2, 3, 4],

  dt: 1 / 60,
  width: FIELD_W,
  height: FIELD_H,

  createWorld(seed, playerCount) {
    const count = seatCount(playerCount);
    const arena = makeArena((seed | 0) === 0 ? 0x9e3779b9 | 0 : seed | 0, count);
    return {
      tick: 0,
      rng: arena.rng,
      nextShellId: 1,
      obstacles: arena.obstacles,
      tanks: spawnsFor(count).map(makeTank),
      shells: [],
      sparks: [],
      over: false,
      winner: null,
    };
  },

  emptyInput() {
    return { turn: 0, drive: 0, aim: null, fire: false };
  },

  step(world, inputs, dt) {
    // A finished match holds its last frame. Returning the same world is pure.
    if (world.over) return world;

    let rng = world.rng;

    const sparks: Spark[] = [];
    for (const s of world.sparks) {
      const life = s.life - 1;
      if (life <= 0) continue;
      // Debris on a floor, so it just slows down — no gravity in plan view.
      sparks.push({ x: s.x + s.vx * dt, y: s.y + s.vy * dt, vx: s.vx * 0.9, vy: s.vy * 0.9, life });
    }

    const burst = (x: number, y: number, count: number, spread: number) => {
      for (let i = 0; i < count; i++) {
        rng = nextRng(rng);
        const angle = unit(rng) * Math.PI * 2;
        rng = nextRng(rng);
        const speed = 60 + unit(rng) * spread;
        rng = nextRng(rng);
        sparks.push({
          x,
          y,
          vx: Math.cos(angle) * speed,
          vy: Math.sin(angle) * speed,
          life: 8 + Math.floor(unit(rng) * 12),
        });
      }
    };

    const statics: Rect[] = [...WALLS, ...world.obstacles];
    const seats = world.tanks.length;
    const spawns = spawnsFor(seats);

    // Each hull collides against every *other hull's start-of-tick* box, so
    // they're resolved symmetrically instead of whoever moved first winning.
    const tanksOut: Tank[] = [...world.tanks];
    for (let seat = 0; seat < seats; seat++) {
      const solids = [...statics];
      for (let j = 0; j < seats; j++) {
        if (j === seat) continue;
        const other = world.tanks[j];
        if (other.respawn > 0) continue;
        solids.push({ x: other.x - TANK_R, y: other.y - TANK_R, w: TANK_R * 2, h: TANK_R * 2 });
      }
      tanksOut[seat] = stepTank(world.tanks[seat], spawns[seat], inputs[seat], solids, dt);
    }

    // Firing. A new shell doesn't travel until the next tick, so a point-blank
    // shot can't teleport past its target.
    let nextShellId = world.nextShellId;
    const spawned: Shell[] = [];
    for (let seat = 0; seat < seats; seat++) {
      const t = tanksOut[seat];
      if (!inputs[seat]?.fire || t.respawn > 0 || t.reload > 0) continue;
      const dx = Math.cos(t.turret);
      const dy = Math.sin(t.turret);
      t.reload = RELOAD_TICKS;
      spawned.push({
        id: nextShellId++,
        x: t.x + dx * MUZZLE,
        y: t.y + dy * MUZZLE,
        vx: dx * SHELL_SPEED,
        vy: dy * SHELL_SPEED,
        owner: seat,
        bounces: 0,
        life: SHELL_LIFE,
      });
    }

    // Shell integration, substepped fine enough that nothing crosses a 26px
    // block in one go and nothing reflects off the far face of a wall.
    const killed: boolean[] = world.tanks.map(() => false);
    const shells: Shell[] = [];
    for (const b0 of world.shells) {
      const b: Shell = { ...b0, life: b0.life - 1 };
      let alive = b.life > 0;
      const speed = Math.hypot(b.vx, b.vy);
      const steps = Math.max(1, Math.min(8, Math.ceil((speed * dt) / 4)));
      const sdt = dt / steps;

      for (let i = 0; i < steps && alive; i++) {
        const px = b.x;
        const py = b.y;
        b.x += b.vx * sdt;
        b.y += b.vy * sdt;

        for (let seat = 0; seat < seats && alive; seat++) {
          const t = tanksOut[seat];
          if (t.respawn > 0 || t.invuln > 0 || killed[seat]) continue;
          // Your own shell is inert until it has bounced. That makes the bank
          // shot a real risk rather than a way to shoot your own feet off.
          if (seat === b.owner && b.bounces === 0) continue;
          const dx = b.x - t.x;
          const dy = b.y - t.y;
          if (dx * dx + dy * dy > HIT_R * HIT_R) continue;
          killed[seat] = true;
          if (seat !== b.owner) tanksOut[b.owner] = { ...tanksOut[b.owner], kills: tanksOut[b.owner].kills + 1 };
          burst(b.x, b.y, 16, 260);
          alive = false;
        }
        if (!alive) break;

        if (ricochet(b, px, py, statics)) {
          if (b.bounces >= MAX_BOUNCES) {
            burst(b.x, b.y, 3, 90);
            alive = false;
            break;
          }
          b.bounces += 1;
          burst(b.x, b.y, 2, 70);
        }

        // Belt and braces: nothing should escape the walls, but a shell that
        // somehow does is gone rather than gone forever.
        if (b.x < 0 || b.x > FIELD_W || b.y < 0 || b.y > FIELD_H) {
          alive = false;
          break;
        }
      }

      if (alive) shells.push(b);
    }
    for (const b of spawned) shells.push(b);

    for (let seat = 0; seat < seats; seat++) {
      if (!killed[seat]) continue;
      const t = { ...tanksOut[seat] };
      t.lives -= 1;
      t.speed = 0;
      t.respawn = RESPAWN_TICKS;
      tanksOut[seat] = t;
    }

    const tick = world.tick + 1;
    let over = false;
    let winner: PlayerIndex | null = null;
    // Last hull standing takes it. Nobody standing — everyone left burned on the
    // same tick — is the draw the duel already models when two shells trade.
    const standing: PlayerIndex[] = [];
    for (let seat = 0; seat < seats; seat++) if (tanksOut[seat].lives > 0) standing.push(seat);
    if (standing.length <= 1) {
      over = true;
      winner = standing.length === 1 ? standing[0] : null;
    } else if (tick >= MATCH_TICKS) {
      // Time called: whoever has most hull left takes it, and a tie at the top
      // is a draw.
      over = true;
      let best = -1;
      let bestSeat: PlayerIndex | null = null;
      for (let seat = 0; seat < seats; seat++) {
        const lives = tanksOut[seat].lives;
        if (lives > best) {
          best = lives;
          bestSeat = seat;
        } else if (lives === best) {
          bestSeat = null;
        }
      }
      winner = bestSeat;
    }

    return {
      tick,
      rng,
      nextShellId,
      obstacles: world.obstacles,
      tanks: tanksOut,
      shells,
      sparks: sparks.length > MAX_SPARKS ? sparks.slice(sparks.length - MAX_SPARKS) : sparks,
      over,
      winner,
    };
  },

  /**
   * A gunner that respects its own ricochet.
   *
   * It lays the turret on the nearest live rival — nearest, not "the other
   * one", because past two seats there isn't one — and only pulls on a line it
   * can see all the way through. It never banks a shot, which is exactly where
   * a human beats it: it plays the line and not the geometry, so a block it
   * cannot see past is cover it will not shoot through, and it can be walked
   * round the far side of one all day. It also sees shells late and answers
   * them by sliding off the line, which a shot from close in gets inside of.
   */
  bot(world, seat, tick) {
    const idle: TanksInput = { turn: 0, drive: 0, aim: null, fire: false };
    const me = world.tanks[seat];
    if (world.over || me.lives <= 0 || me.respawn > 0) return idle;

    // Whichever hull is worth shooting, which past two seats is not simply the
    // nearest: hulls left is worth ground. A free-for-all where everyone
    // fights their neighbour is one the crew nobody reached wins by sitting
    // still, so the one still on full hulls pulls guns toward it.
    let mark = -1;
    let best = Infinity;
    let dist = 0;
    for (let j = 0; j < world.tanks.length; j++) {
      if (j === seat) continue;
      const other = world.tanks[j];
      if (other.lives <= 0 || other.respawn > 0) continue;
      const d = Math.sqrt((other.x - me.x) ** 2 + (other.y - me.y) ** 2);
      const score = d - other.lives * 120;
      if (score >= best) continue;
      best = score;
      dist = d;
      mark = j;
    }
    if (mark < 0) return idle;

    const them = world.tanks[mark];
    const bearing = Math.atan2(them.y - me.y, them.x - me.x);

    // Lead part of the mark's travel over the shell's flight. Part, not all:
    // a solved intercept hits a moving target every time and that is a wall.
    const lead = (BOT_LEAD * dist * them.speed) / SHELL_SPEED;
    const aim = Math.atan2(
      them.y + Math.sin(them.hull) * lead - me.y,
      them.x + Math.cos(them.hull) * lead - me.x
    );

    // Fire discipline is on the turret's *actual* bearing, not the one we just
    // asked for — the slew means those differ for a good half second.
    const dirX = Math.cos(me.turret);
    const dirY = Math.sin(me.turret);
    const muzzleX = me.x + dirX * MUZZLE;
    const muzzleY = me.y + dirY * MUZZLE;
    const endX = muzzleX + dirX * dist;
    const endY = muzzleY + dirY * dist;
    const fire =
      me.reload === 0 &&
      them.invuln === 0 &&
      Math.abs(wrap(aim - me.turret)) < BOT_AIM_TOL &&
      !botSegmentBlocked(muzzleX, muzzleY, endX, endY, WALLS, SHELL_R) &&
      !botSegmentBlocked(muzzleX, muzzleY, endX, endY, world.obstacles, SHELL_R);

    // Identical hulls in a symmetric arena drive in lockstep, trade shots on
    // the same tick and draw every match. So the circling hand and the range
    // it holds change on a beat, offset by seat — off the tick rather than off
    // the seat alone, or the seat dealt the better numbers would simply win.
    const beat = Math.floor(tick / 200) + seat;
    const orbit = beat % 2 === 0 ? 1 : -1;
    const far = BOT_FAR + (beat % 3) * 45;

    // Where we want to *travel*. The turret is steered separately, so backing
    // off never means looking away. Cover it cannot shoot past is cover it
    // walks round: no line means close the range, whatever the range is.
    const seen =
      !botSegmentBlocked(me.x, me.y, them.x, them.y, WALLS, SHELL_R) &&
      !botSegmentBlocked(me.x, me.y, them.x, them.y, world.obstacles, SHELL_R);
    // A loaded gun and a line to use it on is worth more than any manoeuvre:
    // it plants and lays the turret rather than circling out of its own shot.
    // Everything else — the orbit, the back-off — happens while reloading.
    // It will not plant in front of a loaded gun at knife range, though: two
    // crews that both stop and fire inside a hull's length trade every time,
    // and a trade scores nobody.
    const knife = dist < 150 && them.reload === 0;
    const laying = seen && me.reload === 0 && them.invuln === 0 && !knife;
    // Closing is done on a curve, not a charge: two hulls that drive straight
    // at each other arrive nose to nose and trade both lives on one tick. The
    // arc is a different width for each seat, so a mirrored pair no longer
    // mirrors — an opposite *hand* would, which is why the width carries it.
    const arc = orbit * (0.3 + (beat % 3) * 0.15);
    let course = bearing + arc;
    if (seen && !laying) {
      if (dist < BOT_NEAR) course = bearing + Math.PI + arc;
      else if (dist <= far) course = bearing + orbit * (Math.PI / 2);
    }

    // Anything that can kill us: a rival's shell, or our own once it has
    // bounced. Slide off its line rather than trying to out-run it. A shell
    // coming in outranks the shot we were lining up.
    let threatened = false;
    for (const s of world.shells) {
      if (s.owner === seat && s.bounces === 0) continue;
      const sp = Math.sqrt(s.vx * s.vx + s.vy * s.vy);
      if (sp === 0) continue;
      const ux = s.vx / sp;
      const uy = s.vy / sp;
      const rx = me.x - s.x;
      const ry = me.y - s.y;
      const along = rx * ux + ry * uy;
      if (along <= 0 || along > BOT_THREAT_RANGE) continue;
      // Signed miss distance. Step further onto the side we are already on.
      const off = rx * -uy + ry * ux;
      if (Math.abs(off) > HIT_R + 16) continue;
      const side = off >= 0 ? 1 : -1;
      course = Math.atan2(ux * side, -uy * side);
      threatened = true;
      break;
    }

    if (laying && !threatened) return { turn: 0, drive: 0, aim, fire };

    // Then take the heading nearest that course with ground actually in front
    // of it. Deflecting costs, so it only bends as far as the block makes it.
    let bestCourse = course;
    let bestScore = -Infinity;
    for (const swing of BOT_SWINGS) {
      for (const sign of swing === 0 ? [1] : [orbit, -orbit]) {
        const a = course + swing * sign;
        const score = botClearRun(world, me.x, me.y, a) - swing * 30;
        if (score <= bestScore) continue;
        bestScore = score;
        bestCourse = a;
      }
    }
    course = bestCourse;

    // Reverse rather than turn the whole hull round: the tracks are quicker
    // backwards than the hull is through 180°. At exactly a right angle the
    // two are equally good, so the threshold leans toward whichever way the
    // tracks are already turning — the hull's own speed is the only memory a
    // per-tick bot has, and without it the choice chatters and it goes nowhere.
    let delta = wrap(course - me.hull);
    let drive = 1;
    const limit = me.speed < -8 ? Math.PI / 2 - 0.45 : Math.PI / 2 + 0.45;
    if (delta > limit) {
      delta -= Math.PI;
      drive = -1;
    } else if (delta < -limit) {
      delta += Math.PI;
      drive = -1;
    }

    return { turn: clamp(delta * 3, -1, 1), drive, aim, fire };
  },

  result(world): GameResult {
    return world.over ? { over: true, winner: world.winner } : { over: false };
  },

  /**
   * The guest steers its own hull and turret directly, so snapping them to a
   * snapshot twenty times a second fights the player's hands. Take the host's
   * world for everything that decides the match — shells, lives, the clock —
   * and keep the viewer's own pose where their own input just put it.
   */
  reconcile(predicted, authoritative, viewer) {
    const auth = authoritative.tanks[viewer];
    const pred = predicted.tanks[viewer];

    // Anything meaning the host and the prediction disagree about *which life
    // we're on* — or drifted far enough to be visibly wrong — snaps outright.
    const diverged =
      auth.respawn > 0 ||
      pred.respawn > 0 ||
      auth.lives !== pred.lives ||
      Math.abs(auth.x - pred.x) > 140 ||
      Math.abs(auth.y - pred.y) > 140;
    if (diverged) return authoritative;

    const tanksOut: Tank[] = [...authoritative.tanks];
    tanksOut[viewer] = {
      ...auth,
      x: pred.x,
      y: pred.y,
      hull: pred.hull,
      turret: pred.turret,
      speed: pred.speed,
    };
    return { ...authoritative, tanks: tanksOut };
  },

  statusFor(world, viewer: Seat) {
    if (world.over) {
      if (world.winner === null) return "Both hulls burning — a draw.";
      return world.winner === viewer ? "The arena is yours." : "You're out of hulls.";
    }
    const me = world.tanks[viewer];
    if (me.lives <= 0) return "Out of hulls — watching it out.";
    if (me.respawn > 0) return `Rebuilding in ${Math.ceil(me.respawn / 60)}…`;
    const mine = `${me.lives} ${me.lives === 1 ? "hull" : "hulls"} left`;
    if (world.tanks.length === 2) {
      return `${mine} · opponent has ${world.tanks[viewer === 0 ? 1 : 0].lives}`;
    }
    const rivals = world.tanks.filter((t, seat) => seat !== viewer && t.lives > 0).length;
    return `${mine} · ${rivals} ${rivals === 1 ? "rival" : "rivals"} still in it`;
  },
};
