import type { GameResult, PlayerIndex, RealtimeGameDef, Seat } from "@/games/types";

/* ------------------------------------------------------------------ *
 * Tanks — a top-down arena duel.
 *
 * The whole game is the ricochet: shells are fast, cheap to fire, and
 * bounce twice before they die, so the arena's blocks are cover and
 * bank shots in equal measure. A shell that has bounced will happily
 * kill the tank that fired it.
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

/** Seat 0 starts on the left facing in, seat 1 on the right facing back. */
export const SPAWNS: readonly { x: number; y: number; hull: number }[] = [
  { x: 92, y: FIELD_H / 2, hull: 0 },
  { x: FIELD_W - 92, y: FIELD_H / 2, hull: Math.PI },
];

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
  tanks: [Tank, Tank];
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

/**
 * Rolls the block layout. Mirrored about the centre line so neither seat gets
 * the better half, and everything stays clear of both spawn corridors — the
 * variety is in where the cover sits, not in whether you can get out of the box.
 */
function makeArena(seed: number): { rng: number; obstacles: Rect[] } {
  let rng = seed;
  const roll = (lo: number, hi: number) => {
    rng = nextRng(rng);
    return Math.round(lo + unit(rng) * (hi - lo));
  };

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

function makeTank(seat: PlayerIndex): Tank {
  const spawn = SPAWNS[seat];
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

function stepTank(t0: Tank, seat: PlayerIndex, input: TanksInput, solids: Rect[], dt: number): Tank {
  const t: Tank = { ...t0 };

  if (t.reload > 0) t.reload -= 1;
  if (t.invuln > 0) t.invuln -= 1;

  if (t.respawn > 0) {
    t.respawn -= 1;
    t.speed = 0;
    if (t.respawn === 0) {
      const spawn = SPAWNS[seat];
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

/* --------------------------------- the def ---------------------------------- */

export const tanks: RealtimeGameDef<TanksWorld, TanksInput> = {
  kind: "realtime",
  id: "tanks",
  name: "Tanks",
  tagline: "Bank it off the wall",
  blurb:
    "A top-down duel in a walled arena. Drive the hull, aim the turret where you like, and fire shells that ricochet twice — including back into you. Three lives each.",
  estMinutes: 6,

  dt: 1 / 60,
  width: FIELD_W,
  height: FIELD_H,

  createWorld(seed) {
    const arena = makeArena((seed | 0) === 0 ? 0x9e3779b9 | 0 : seed | 0);
    return {
      tick: 0,
      rng: arena.rng,
      nextShellId: 1,
      obstacles: arena.obstacles,
      tanks: [makeTank(0), makeTank(1)],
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

    // Each hull collides against the *other hull's start-of-tick* box, so the
    // two are resolved symmetrically instead of whoever moved first winning.
    const tanksOut: [Tank, Tank] = [world.tanks[0], world.tanks[1]];
    for (let i = 0; i < 2; i++) {
      const seat: PlayerIndex = i === 0 ? 0 : 1;
      const other = world.tanks[seat === 0 ? 1 : 0];
      const solids =
        other.respawn > 0
          ? statics
          : [
              ...statics,
              { x: other.x - TANK_R, y: other.y - TANK_R, w: TANK_R * 2, h: TANK_R * 2 },
            ];
      tanksOut[seat] = stepTank(world.tanks[seat], seat, inputs[seat], solids, dt);
    }

    // Firing. A new shell doesn't travel until the next tick, so a point-blank
    // shot can't teleport past its target.
    let nextShellId = world.nextShellId;
    const spawned: Shell[] = [];
    for (let i = 0; i < 2; i++) {
      const seat: PlayerIndex = i === 0 ? 0 : 1;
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
    const killed: [boolean, boolean] = [false, false];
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

        for (let j = 0; j < 2 && alive; j++) {
          const seat: PlayerIndex = j === 0 ? 0 : 1;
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

    for (let i = 0; i < 2; i++) {
      const seat: PlayerIndex = i === 0 ? 0 : 1;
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
    const out0 = tanksOut[0].lives <= 0;
    const out1 = tanksOut[1].lives <= 0;
    if (out0 || out1) {
      over = true;
      winner = out0 && out1 ? null : out0 ? 1 : 0;
    } else if (tick >= MATCH_TICKS) {
      // Time called: whoever has more hull left takes it, else it's a draw.
      over = true;
      winner =
        tanksOut[0].lives === tanksOut[1].lives ? null : tanksOut[0].lives > tanksOut[1].lives ? 0 : 1;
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

    const tanksOut: [Tank, Tank] = [authoritative.tanks[0], authoritative.tanks[1]];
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
    if (me.respawn > 0) return `Rebuilding in ${Math.ceil(me.respawn / 60)}…`;
    const them = world.tanks[viewer === 0 ? 1 : 0];
    return `${me.lives} ${me.lives === 1 ? "hull" : "hulls"} left · opponent has ${them.lives}`;
  },
};
