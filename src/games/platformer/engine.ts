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

/* ----------------------------------- bot ----------------------------------- */

/** What a full jump clears, less a margin for the flat top of the arc. */
const BOT_REACH = 140;
/** Horizontal run-up from which a jump still lands on the ledge. */
const BOT_RUNUP = 105;
/** Feet within this of the rival's are the same tier — the gun is already level. */
const BOT_TIER = 40;
/** It ignores a bullet further off than this: it reacts late, on purpose. */
const BOT_DODGE_RANGE = 190;
/**
 * How far off it wants to stand. The muzzle sits 20px along the barrel, so a
 * bot that walks all the way onto its rival spawns its bullets past them and
 * empties the magazine into thin air — the first version of this did exactly
 * that and took ten minutes to land three hits.
 */
const BOT_STANDOFF = 130;
/**
 * Closer than this and there is no shot to take: the muzzle is already past
 * them. Standing inside someone is the one position this gun cannot answer, so
 * it steps off rather than shooting at their back.
 */
const BOT_MIN_GAP = 46;

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

/** Nothing solid between two points on one flat line — the only line a shot takes. */
function botClearLane(x0: number, x1: number, y: number): boolean {
  const lo = Math.min(x0, x1);
  const hi = Math.max(x0, x1);
  for (const s of SOLIDS) {
    if (y < s.y || y > s.y + s.h) continue;
    if (s.x < hi && s.x + s.w > lo) return false;
  }
  return true;
}

/** The ledge to take next on the way up toward `towardX`, if one is in reach. */
function botLedge(f: Fighter, towardX: number): Solid | null {
  const feet = f.y + PLAYER_H;
  const cx = f.x + PLAYER_W / 2;
  let best: Solid | null = null;
  let bestCost = Infinity;
  for (const s of SOLIDS) {
    const rise = feet - s.y;
    if (rise < 24 || rise > BOT_REACH) continue;
    // The side walls are tall, not standable — a ledge has to be wider than you.
    if (s.w < PLAYER_W * 2) continue;
    const landing = clamp(towardX, s.x + PLAYER_W, s.x + s.w - PLAYER_W);
    const cost = Math.abs(landing - cx) + rise * 0.25;
    if (cost < bestCost) {
      bestCost = cost;
      best = s;
    }
  }
  return best;
}

/** The surface underfoot, so a bot on a tier knows where the tier ends. */
function botStanding(f: Fighter): Solid | null {
  const feet = f.y + PLAYER_H;
  for (const s of SOLIDS) {
    if (Math.abs(feet - s.y) > 2) continue;
    if (f.x + PLAYER_W > s.x && f.x < s.x + s.w) return s;
  }
  return null;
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

  /**
   * A brawler, not an aimbot.
   *
   * It climbs to the rival's tier, plants itself once the lane is clear and
   * fires down it. The barrel points wherever it last walked, so every change
   * of mind costs it the beat it takes to turn around — which is the hole in
   * it: cross its face and it has to walk back the other way before it can
   * answer, and it dodges by jumping, which does nothing at point-blank range.
   */
  bot(world, seat, tick) {
    const idle: PlatformerInput = { left: false, right: false, jump: false, shoot: false };
    const me = world.fighters[seat];
    if (world.over || me.respawn > 0) return idle;
    const them = world.fighters[seat === 0 ? 1 : 0];

    const myCx = me.x + PLAYER_W / 2;
    // The muzzle line. Flat by design, so height is solved by jumping.
    const myCy = me.y + PLAYER_H / 2 - 2;
    const theirCx = them.x + PLAYER_W / 2;
    /** Positive means they are above us. */
    const rise = me.y - them.y;

    // A shot only connects when their box straddles that line, and only in the
    // direction we happen to be facing.
    const level = myCy > them.y - BULLET_R && myCy < them.y + PLAYER_H + BULLET_R;
    const lane = them.respawn === 0 && level && botClearLane(myCx, theirCx, myCy);
    const facing = (theirCx - myCx) * me.facing > 0;

    // Dodge: a bullet on our own line is a hit unless the feet leave it. But
    // with a loaded gun and the rival in the open, it trades instead — two of
    // these jumping over each other's fire never land a shot at all.
    let wantJump = false;
    if (!(lane && facing && me.cooldown === 0)) {
      for (const b of world.bullets) {
        if (b.owner === seat) continue;
        if (b.y < me.y || b.y > me.y + PLAYER_H) continue;
        if ((myCx - b.x) * b.vx <= 0) continue; // travelling away
        if (Math.abs(b.x - myCx) > BOT_DODGE_RANGE) continue;
        wantJump = true;
        break;
      }
    }

    // Two of these in a mirrored arena settle at the same range, dodge the
    // same bullet on the same tick and never land anything. So it works the
    // range on a four-second beat, offset by seat: one is closing while the
    // other opens. Off the tick rather than off the seat, or whichever seat
    // drew the shorter range would simply win every match.
    const pressing = (Math.floor(tick / 240) + seat) % 2 === 0;
    const reach = pressing ? 420 : 270;
    const standoff = BOT_STANDOFF + (pressing ? 0 : 70);

    const gap = theirCx - myCx;
    // Hold the standoff whatever else is going on — including while they are
    // down, or it parks on the respawn point and shoots over their head.
    let targetX = theirCx - (gap >= 0 ? 1 : -1) * standoff;
    let planted = false;
    if (rise > BOT_TIER) {
      const ledge = botLedge(me, theirCx);
      if (ledge) {
        targetX = clamp(theirCx, ledge.x + PLAYER_W, ledge.x + ledge.w - PLAYER_W);
        if (me.onGround && Math.abs(targetX - myCx) < BOT_RUNUP) wantJump = true;
      }
    } else if (rise < -BOT_TIER) {
      // Pacing a ledge over their head shoots nothing, so walk off the near end.
      const under = botStanding(me);
      if (under && under.w < FIELD_W && Math.abs(gap) < 90) {
        const toLeft = myCx - under.x;
        targetX = toLeft < under.x + under.w - myCx ? under.x - 40 : under.x + under.w + 40;
      }
    } else if (lane && Math.abs(gap) < reach) {
      // A clear lane is stood in, not given up: backing away from someone
      // walking at you with the trigger down turns your back to them, and a
      // bot that turns its back never faces front again — walking away is
      // facing away, which is no shot, which is more walking away.
      planted = Math.abs(gap) > BOT_MIN_GAP;
      // Unless it is inside them, where there is no shot to stand for. Open
      // the range toward the middle: a hug taken to the wall ends with neither
      // of them able to fire at all.
      if (!planted) targetX = myCx + (myCx < FIELD_W / 2 ? standoff : -standoff);
    }

    let left = false;
    let right = false;
    if (!planted) {
      // Keeping the standoff can want ground that isn't there. Backed onto the
      // wall it stops asking, turns round and trades instead of shoving at it.
      const dx = clamp(targetX, 24 + PLAYER_W / 2, FIELD_W - 24 - PLAYER_W / 2) - myCx;
      if (dx > 10) right = true;
      else if (dx < -10) left = true;
    }
    // Nowhere to walk and pointing the wrong way: tap round to face them.
    if (!left && !right && !facing && Math.abs(rise) <= BOT_TIER) {
      if (theirCx > myCx) right = true;
      else left = true;
    }

    // Press jump only where it does something: from the ground to start one,
    // and while still climbing to keep the arc from being cut short. Letting
    // go at the apex is what makes the next press an edge at all.
    const jump =
      (wantJump && (me.onGround || me.coyote > 0)) || (!me.onGround && me.vy < JUMP_CUT_VY);

    return { left, right, jump, shoot: lane && facing };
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
