import type { PlayerIndex, RealtimeGameDef } from "@/games/types";

/* ------------------------------------------------------------------ *
 * Standoff — a two-player platformer deathmatch.
 *
 * Everything in here is pure: no Math.random, no Date.now, no module
 * state that changes. Both peers run `step` on their own machine, so
 * any drift between them is a bug that compounds. Timers are integer
 * tick counters stored in the world; bullet ids come from a counter in
 * the world; anything stochastic pulls from the world's xorshift seed.
 * ------------------------------------------------------------------ */

/**
 * Keyboard only. There is no aim vector: you shoot where you face, and you face
 * where you last moved. That makes the duel about position and timing rather
 * than cursor speed, and it means the whole game is playable from one hand.
 */
export type PlatformerInput = {
  left: boolean;
  right: boolean;
  jump: boolean;
  shoot: boolean;
};

export type Solid = { x: number; y: number; w: number; h: number };

export type Fighter = {
  /** Top-left of the AABB. */
  x: number;
  y: number;
  vx: number;
  vy: number;
  /** Where the barrel points, and the only direction this fighter can shoot. */
  facing: 1 | -1;
  health: number;
  lives: number;
  deaths: number;
  onGround: boolean;
  /** Ticks of coyote time left after walking off an edge. */
  coyote: number;
  /** Ticks left on a buffered jump press. */
  buffer: number;
  /** Previous frame's jump state, for edge detection. */
  jumpHeld: boolean;
  /** Ticks until the next shot is allowed. */
  cooldown: number;
  /** Ticks until respawn. Greater than zero means dead. */
  respawn: number;
  /** Ticks of spawn protection left. */
  invuln: number;
  /** Cosmetic hit flash, in ticks. */
  flash: number;
};

export type Bullet = {
  id: number;
  x: number;
  y: number;
  vx: number;
  vy: number;
  owner: PlayerIndex;
  /** Ticks before it expires on its own. */
  life: number;
};

/** Cosmetic impact debris. Deterministic — driven by the world's PRNG. */
export type Spark = { x: number; y: number; vx: number; vy: number; life: number };

export type PlatformerWorld = {
  tick: number;
  /** xorshift32 state. */
  rng: number;
  nextBulletId: number;
  fighters: [Fighter, Fighter];
  bullets: Bullet[];
  sparks: Spark[];
  over: boolean;
  winner: PlayerIndex | null;
};

/* ---------------------------------- field ---------------------------------- */

export const FIELD_W = 960;
export const FIELD_H = 560;

export const PLAYER_W = 22;
export const PLAYER_H = 34;

/**
 * The arena. Mirrored about x = 480 so neither seat gets a better half.
 * Everything is solid on every face — no one-way platforms.
 *
 * The tiers step up by ~100px, which a full jump clears with margin, and each
 * one leaves open sky above the ledge below it so there's always a way up.
 * Both spawns sit clear of any ceiling.
 */
export const SOLIDS: readonly Solid[] = [
  { x: 0, y: 524, w: 960, h: 36 }, // floor
  { x: 0, y: 0, w: 24, h: 560 }, // left wall
  { x: 936, y: 0, w: 24, h: 560 }, // right wall
  { x: 190, y: 428, w: 180, h: 16 }, // tier one
  { x: 590, y: 428, w: 180, h: 16 },
  { x: 270, y: 328, w: 172, h: 16 }, // tier two
  { x: 518, y: 328, w: 172, h: 16 },
  { x: 396, y: 228, w: 168, h: 16 }, // the high deck
];

export const SPAWNS: readonly { x: number; y: number }[] = [
  { x: 110, y: 490 },
  { x: FIELD_W - 110 - PLAYER_W, y: 490 },
];

/* -------------------------------- constants -------------------------------- */

export const MAX_HEALTH = 100;
export const MAX_LIVES = 3;

const GRAVITY = 1900;
const MAX_FALL = 1250;
const RUN_ACCEL = 2200;
const RUN_MAX = 250;
const GROUND_FRICTION = 2000;
const AIR_FRICTION = 500;
/** Peaks at ~156px, comfortably above the arena's ~100px tier gaps. */
const JUMP_VY = -770;
/** Releasing jump early clips the arc — the difference between a hop and a leap. */
const JUMP_CUT_VY = -260;

const COYOTE_TICKS = 6; // 0.1s
const BUFFER_TICKS = 6; // 0.1s
export const RESPAWN_TICKS = 90; // 1.5s
const INVULN_TICKS = 75; // 1.25s

const FIRE_COOLDOWN = 15; // 4 shots/sec at 60Hz
const BULLET_SPEED = 700;
const BULLET_LIFE = 150;
export const BULLET_R = 3;
const MUZZLE = 20;
const DAMAGE = 17;

const MAX_SPARKS = 120;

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

function pointInSolids(x: number, y: number): boolean {
  for (const s of SOLIDS) {
    if (x >= s.x && x <= s.x + s.w && y >= s.y && y <= s.y + s.h) return true;
  }
  return false;
}

function overlaps(x: number, y: number, s: Solid): boolean {
  return x < s.x + s.w && x + PLAYER_W > s.x && y < s.y + s.h && y + PLAYER_H > s.y;
}

function makeFighter(seat: PlayerIndex): Fighter {
  const spawn = SPAWNS[seat];
  return {
    x: spawn.x,
    y: spawn.y,
    vx: 0,
    vy: 0,
    // Both fighters start looking across the arena at each other.
    facing: seat === 0 ? 1 : -1,
    health: MAX_HEALTH,
    lives: MAX_LIVES,
    deaths: 0,
    onGround: true,
    coyote: COYOTE_TICKS,
    buffer: 0,
    jumpHeld: false,
    cooldown: 0,
    respawn: 0,
    invuln: INVULN_TICKS,
    flash: 0,
  };
}

/* ------------------------------ fighter update ----------------------------- */

function stepFighter(f0: Fighter, seat: PlayerIndex, input: PlatformerInput, dt: number): Fighter {
  const f: Fighter = { ...f0 };

  if (f.flash > 0) f.flash -= 1;
  if (f.cooldown > 0) f.cooldown -= 1;
  if (f.invuln > 0) f.invuln -= 1;

  if (f.respawn > 0) {
    f.respawn -= 1;
    f.vx = 0;
    f.vy = 0;
    // Track the key while dead so a held jump doesn't fire the instant you return.
    f.jumpHeld = input.jump;
    if (f.respawn === 0) {
      if (f.lives > 0) {
        const spawn = SPAWNS[seat];
        f.x = spawn.x;
        f.y = spawn.y;
        f.health = MAX_HEALTH;
        f.invuln = INVULN_TICKS;
        f.onGround = false;
        f.coyote = 0;
        f.buffer = 0;
        f.cooldown = 0;
        // Come back looking across the arena, not wherever you died looking.
        f.facing = seat === 0 ? 1 : -1;
      } else {
        // Out of lives: stay down. The match is over, so this never ticks again.
        f.respawn = 1;
      }
    }
    return f;
  }

  const dir = (input.right ? 1 : 0) - (input.left ? 1 : 0);
  // Facing follows the last direction you pressed and holds when you let go —
  // so you can stand still and keep covering the way you were headed.
  if (dir !== 0) f.facing = dir === 1 ? 1 : -1;
  if (dir !== 0) {
    f.vx += dir * RUN_ACCEL * dt;
    if (f.vx > RUN_MAX) f.vx = RUN_MAX;
    if (f.vx < -RUN_MAX) f.vx = -RUN_MAX;
  } else {
    const drag = (f.onGround ? GROUND_FRICTION : AIR_FRICTION) * dt;
    if (f.vx > drag) f.vx -= drag;
    else if (f.vx < -drag) f.vx += drag;
    else f.vx = 0;
  }

  // Jump buffering: a press just before landing still counts.
  if (input.jump && !f.jumpHeld) f.buffer = BUFFER_TICKS;
  f.jumpHeld = input.jump;

  // Coyote time: a few ticks of grace after walking off a ledge.
  if (f.onGround) f.coyote = COYOTE_TICKS;
  else if (f.coyote > 0) f.coyote -= 1;

  if (f.buffer > 0) {
    if (f.coyote > 0) {
      f.vy = JUMP_VY;
      f.buffer = 0;
      f.coyote = 0;
      f.onGround = false;
    } else {
      f.buffer -= 1;
    }
  }
  if (!input.jump && f.vy < JUMP_CUT_VY) f.vy = JUMP_CUT_VY;

  f.vy += GRAVITY * dt;
  if (f.vy > MAX_FALL) f.vy = MAX_FALL;

  // X and Y are resolved separately — that's what keeps corners from snagging.
  f.x += f.vx * dt;
  for (const s of SOLIDS) {
    if (!overlaps(f.x, f.y, s)) continue;
    if (f.vx > 0) f.x = s.x - PLAYER_W;
    else if (f.vx < 0) f.x = s.x + s.w;
    f.vx = 0;
  }
  if (f.x < 0) {
    f.x = 0;
    f.vx = 0;
  } else if (f.x > FIELD_W - PLAYER_W) {
    f.x = FIELD_W - PLAYER_W;
    f.vx = 0;
  }

  f.y += f.vy * dt;
  f.onGround = false;
  for (const s of SOLIDS) {
    if (!overlaps(f.x, f.y, s)) continue;
    if (f.vy > 0) {
      f.y = s.y - PLAYER_H;
      f.onGround = true;
    } else if (f.vy < 0) {
      f.y = s.y + s.h;
    }
    f.vy = 0;
  }
  if (f.y < 0) {
    f.y = 0;
    f.vy = 0;
  } else if (f.y > FIELD_H - PLAYER_H) {
    f.y = FIELD_H - PLAYER_H;
    f.vy = 0;
    f.onGround = true;
  }

  return f;
}

/* --------------------------------- the def --------------------------------- */

export const platformer: RealtimeGameDef<PlatformerWorld, PlatformerInput> = {
  kind: "realtime",
  id: "platformer",
  name: "Standoff",
  tagline: "Two guns, one arena",
  blurb:
    "A single-screen platformer duel: run, jump and shoot across a mirrored arena. Three lives each — take the last one and the match is yours.",
  estMinutes: 7,

  dt: 1 / 60,
  width: FIELD_W,
  height: FIELD_H,

  createWorld(seed) {
    return {
      tick: 0,
      rng: (seed | 0) === 0 ? 0x9e3779b9 | 0 : seed | 0,
      nextBulletId: 1,
      fighters: [makeFighter(0), makeFighter(1)],
      bullets: [],
      sparks: [],
      over: false,
      winner: null,
    };
  },

  emptyInput() {
    return { left: false, right: false, jump: false, shoot: false };
  },

  step(world, inputs, dt) {
    if (world.over) return world;

    let rng = world.rng;

    const sparks: Spark[] = [];
    for (const s of world.sparks) {
      const life = s.life - 1;
      if (life <= 0) continue;
      sparks.push({
        x: s.x + s.vx * dt,
        y: s.y + s.vy * dt,
        vx: s.vx,
        vy: s.vy + GRAVITY * 0.4 * dt,
        life,
      });
    }

    const burst = (x: number, y: number, count: number, spread: number) => {
      for (let i = 0; i < count; i++) {
        rng = nextRng(rng);
        const angle = unit(rng) * Math.PI * 2;
        rng = nextRng(rng);
        const speed = 40 + unit(rng) * spread;
        rng = nextRng(rng);
        sparks.push({
          x,
          y,
          vx: Math.cos(angle) * speed,
          vy: Math.sin(angle) * speed - 40,
          life: 10 + Math.floor(unit(rng) * 14),
        });
      }
    };

    const fighters: [Fighter, Fighter] = [
      stepFighter(world.fighters[0], 0, inputs[0], dt),
      stepFighter(world.fighters[1], 1, inputs[1], dt),
    ];

    // Shooting. New bullets don't travel until next tick, so a point-blank
    // shot can't teleport through the target.
    let nextBulletId = world.nextBulletId;
    const spawned: Bullet[] = [];
    for (let i = 0; i < 2; i++) {
      const seat: PlayerIndex = i === 0 ? 0 : 1;
      const f = fighters[seat];
      const input = inputs[seat];
      if (!input.shoot || f.respawn > 0 || f.cooldown > 0) continue;
      const cx = f.x + PLAYER_W / 2;
      const cy = f.y + PLAYER_H / 2 - 2;
      // Dead flat, along the barrel. No aim vector to normalise and no way to
      // shoot at an angle — height is something you solve by jumping.
      const dx = f.facing;
      f.cooldown = FIRE_COOLDOWN;
      spawned.push({
        id: nextBulletId++,
        x: cx + dx * MUZZLE,
        y: cy,
        vx: dx * BULLET_SPEED,
        vy: 0,
        owner: seat,
        life: BULLET_LIFE,
      });
    }

    // Bullet integration, substepped so nothing tunnels through a 16px ledge.
    const bullets: Bullet[] = [];
    for (const b0 of world.bullets) {
      const b: Bullet = { ...b0, life: b0.life - 1 };
      let alive = b.life > 0;
      const speed = Math.sqrt(b.vx * b.vx + b.vy * b.vy);
      const steps = Math.max(1, Math.min(8, Math.ceil((speed * dt) / 5)));
      const sdt = dt / steps;
      const target = fighters[b.owner === 0 ? 1 : 0];

      for (let i = 0; i < steps && alive; i++) {
        b.x += b.vx * sdt;
        b.y += b.vy * sdt;

        if (b.x < 0 || b.x > FIELD_W || b.y < 0 || b.y > FIELD_H) {
          alive = false;
          break;
        }

        const hittable = target.respawn === 0 && target.invuln === 0 && target.health > 0;
        if (
          hittable &&
          b.x > target.x - BULLET_R &&
          b.x < target.x + PLAYER_W + BULLET_R &&
          b.y > target.y - BULLET_R &&
          b.y < target.y + PLAYER_H + BULLET_R
        ) {
          target.health -= DAMAGE;
          target.flash = 6;
          burst(b.x, b.y, 6, 200);
          alive = false;
          break;
        }

        if (pointInSolids(b.x, b.y)) {
          burst(b.x, b.y, 3, 120);
          alive = false;
          break;
        }
      }

      if (alive) bullets.push(b);
    }
    for (const b of spawned) bullets.push(b);

    // Deaths, lives, and the end of the match.
    for (let i = 0; i < 2; i++) {
      const f = fighters[i === 0 ? 0 : 1];
      if (f.respawn === 0 && f.health <= 0 && f.lives > 0) {
        f.health = 0;
        f.lives -= 1;
        f.deaths += 1;
        f.respawn = RESPAWN_TICKS;
        f.vx = 0;
        f.vy = 0;
        burst(f.x + PLAYER_W / 2, f.y + PLAYER_H / 2, 14, 260);
      }
    }

    let over = false;
    let winner: PlayerIndex | null = null;
    const out0 = fighters[0].lives <= 0;
    const out1 = fighters[1].lives <= 0;
    if (out0 || out1) {
      over = true;
      winner = out0 && out1 ? null : out0 ? 1 : 0;
    }

    return {
      tick: world.tick + 1,
      rng,
      nextBulletId,
      fighters,
      bullets,
      sparks: sparks.length > MAX_SPARKS ? sparks.slice(sparks.length - MAX_SPARKS) : sparks,
      over,
      winner,
    };
  },

  result(world) {
    return world.over ? { over: true, winner: world.winner } : { over: false };
  },

  /**
   * The guest predicts its own fighter locally, so snapping it to a snapshot
   * 20 times a second makes it judder. Take everything authoritative except
   * the viewer's own position and velocity — health, lives, deaths and the
   * whole bullet list stay the host's call.
   */
  reconcile(predicted, authoritative, viewer) {
    const auth = authoritative.fighters[viewer];
    const pred = predicted.fighters[viewer];

    // Anything that means the host and the prediction disagree about *which
    // life we're on* — or drifted far enough to be visibly wrong — snaps.
    const diverged =
      auth.respawn > 0 ||
      pred.respawn > 0 ||
      auth.lives !== pred.lives ||
      auth.deaths !== pred.deaths ||
      Math.abs(auth.x - pred.x) > 120 ||
      Math.abs(auth.y - pred.y) > 120;
    if (diverged) return authoritative;

    const fighters: [Fighter, Fighter] = [authoritative.fighters[0], authoritative.fighters[1]];
    fighters[viewer] = {
      ...auth,
      x: pred.x,
      y: pred.y,
      vx: pred.vx,
      vy: pred.vy,
      onGround: pred.onGround,
      coyote: pred.coyote,
      buffer: pred.buffer,
      jumpHeld: pred.jumpHeld,
      facing: pred.facing,
    };
    return { ...authoritative, fighters };
  },

  statusFor(world, viewer) {
    if (world.over) {
      if (world.winner === null) return "Both fighters down — a draw.";
      return world.winner === viewer ? "You take the arena." : "You're out of lives.";
    }
    const me = world.fighters[viewer];
    if (me.respawn > 0) return `Respawning in ${Math.ceil(me.respawn / 60)}…`;
    const them = world.fighters[viewer === 0 ? 1 : 0];
    return `${me.lives} ${me.lives === 1 ? "life" : "lives"} left · opponent has ${them.lives}`;
  },
};
