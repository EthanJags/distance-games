import type { PlayerIndex, RealtimeGameDef } from "@/games/types";

/* ------------------------------------------------------------------ *
 * Orbit — Spacewar!, 1962, as a two-player duel.
 *
 * The star at the centre is the game. It pulls on ships and torpedoes
 * alike, the field wraps at every edge, and there is no friction — so
 * flying straight at someone is the worst thing you can do. Good play
 * is falling toward the star and letting it throw you where you wanted
 * to go.
 *
 * Everything here is pure: no Math.random, no Date.now, no module state
 * that changes. Both peers run `step` on their own machine, so any drift
 * compounds silently. Timers are integer tick counters in the world,
 * torpedo ids come from a counter in the world, and anything stochastic
 * — hyperspace, debris — pulls from the world's xorshift.
 * ------------------------------------------------------------------ */

/**
 * Keyboard only, and deliberately five bits wide. There is no aim: a torpedo
 * leaves along the nose carrying the ship's own momentum, so pointing and
 * moving are the same problem.
 */
export type SpacewarInput = {
  left: boolean;
  right: boolean;
  thrust: boolean;
  fire: boolean;
  /** The panic button. Edge-triggered — holding it doesn't jump twice. */
  hyper: boolean;
};

export type Ship = {
  x: number;
  y: number;
  vx: number;
  vy: number;
  /** Radians, 0 pointing along +x. Also the barrel direction. */
  heading: number;
  lives: number;
  deaths: number;
  /** Thrust propellant, 0..MAX_FUEL. Regenerates only while coasting. */
  fuel: number;
  /** Ticks until the next torpedo is allowed. */
  reload: number;
  /** Ticks until respawn. Greater than zero means dead. */
  respawn: number;
  /** Ticks of spawn protection left. The star ignores it. */
  invuln: number;
  /** Ticks until hyperspace is available again. */
  hyperCool: number;
  /** Previous tick's hyper state, for edge detection. */
  hyperHeld: boolean;
  /** Cosmetic: ticks of visible exhaust left. */
  burn: number;
};

export type Torpedo = {
  id: number;
  x: number;
  y: number;
  vx: number;
  vy: number;
  owner: PlayerIndex;
  /** Ticks before it burns out on its own. */
  life: number;
};

/** Cosmetic wreckage. Deterministic — driven by the world's PRNG. */
export type Debris = { x: number; y: number; vx: number; vy: number; life: number };

export type SpacewarWorld = {
  tick: number;
  /** xorshift32 state. */
  rng: number;
  nextTorpedoId: number;
  ships: [Ship, Ship];
  torpedoes: Torpedo[];
  debris: Debris[];
  over: boolean;
  winner: PlayerIndex | null;
};

/* ---------------------------------- field ---------------------------------- */

export const FIELD_W = 900;
export const FIELD_H = 620;

export const STAR_X = FIELD_W / 2;
export const STAR_Y = FIELD_H / 2;
/** Drawn radius of the star's disc. */
export const STAR_R = 30;
/** A shade wider than the disc, so a graze reads as fair rather than cheap. */
export const STAR_KILL_R = STAR_R + 5;

export const SHIP_R = 12;
export const TORPEDO_R = 3;

/**
 * The line a hull dies on. Exported because the stage draws it — a hazard you
 * can't see the edge of isn't a hazard, it's a trick.
 */
export const STAR_HAZARD_R = STAR_KILL_R + SHIP_R * 0.5;

/**
 * Gravitational parameter. Picked so that a circular orbit at the spawn radius
 * runs at a speed a player can actually fly against — see ORBIT_V below.
 */
const MU = 4_200_000;
/** Softens the singularity so a grazing torpedo can't take an infinite kick. */
const MIN_R2 = STAR_R * STAR_R;

/* -------------------------------- constants -------------------------------- */

export const MAX_LIVES = 3;
export const MAX_FUEL = 100;
/** Three minutes. A stalemate in a frictionless box could otherwise run forever. */
export const MATCH_TICKS = 60 * 60 * 3;

const ROT_SPEED = 3.0; // rad/s
const THRUST_ACCEL = 240;
const FUEL_BURN = 26; // per second — about 3.8s of continuous burn
const FUEL_REGEN = 9; // per second, coasting only
/** Keeps a slingshot from outrunning the collision substeps. */
const MAX_SHIP_SPEED = 520;
const MAX_TORPEDO_SPEED = 900;

const TORPEDO_SPEED = 300;
const TORPEDO_LIFE = 165;
const RELOAD_TICKS = 26;

export const RESPAWN_TICKS = 100;
const INVULN_TICKS = 70;

export const HYPER_COOL_TICKS = 150;
/** The price of the panic button: roughly one jump in seven doesn't arrive. */
const HYPER_FAIL = 0.14;
/** Jumps land inside this inset, so you never materialise half off the field. */
const HYPER_MARGIN = 40;

const MAX_DEBRIS = 140;

/* --------------------------------- spawns ---------------------------------- */

const SPAWN_R = 250;
/** Circular-orbit speed at the spawn radius: sqrt(MU / r). */
const ORBIT_V = Math.sqrt(MU / SPAWN_R);

/**
 * Mirrored about the star, and moving — both seats open in the same circular
 * orbit, running the same way round. A player who touches nothing still flies.
 */
export const SPAWNS: readonly { x: number; y: number; vx: number; vy: number; heading: number }[] = [
  { x: STAR_X - SPAWN_R, y: STAR_Y, vx: 0, vy: -ORBIT_V, heading: -Math.PI / 2 },
  { x: STAR_X + SPAWN_R, y: STAR_Y, vx: 0, vy: ORBIT_V, heading: Math.PI / 2 },
];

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

/** Folds a coordinate back into the field. Positions are always stored wrapped. */
function wrap(v: number, span: number): number {
  const x = v % span;
  return x < 0 ? x + span : x;
}

/**
 * Shortest signed separation on a looping axis. Both arguments are already
 * wrapped, so one fold in each direction is enough.
 */
function wrapDelta(d: number, span: number): number {
  const half = span / 2;
  if (d > half) return d - span;
  if (d < -half) return d + span;
  return d;
}

/** Squared distance between two wrapped points. */
function wrapDist2(ax: number, ay: number, bx: number, by: number): number {
  const dx = wrapDelta(bx - ax, FIELD_W);
  const dy = wrapDelta(by - ay, FIELD_H);
  return dx * dx + dy * dy;
}

/**
 * Distance to the star. The star sits dead centre, so the direct vector is
 * always the short way round and no wrapping is needed here.
 */
function starDist2(x: number, y: number): number {
  const dx = x - STAR_X;
  const dy = y - STAR_Y;
  return dx * dx + dy * dy;
}

/** Inverse-square pull toward the star, softened inside the disc. */
function gravity(x: number, y: number): { ax: number; ay: number } {
  const dx = STAR_X - x;
  const dy = STAR_Y - y;
  const r2 = Math.max(dx * dx + dy * dy, MIN_R2);
  const r = Math.sqrt(r2);
  const a = MU / r2;
  return { ax: (a * dx) / r, ay: (a * dy) / r };
}

function normalizeAngle(a: number): number {
  const t = a % (Math.PI * 2);
  return t > Math.PI ? t - Math.PI * 2 : t < -Math.PI ? t + Math.PI * 2 : t;
}

function clampSpeed(vx: number, vy: number, max: number): { vx: number; vy: number } {
  const s2 = vx * vx + vy * vy;
  if (s2 <= max * max) return { vx, vy };
  const s = Math.sqrt(s2);
  return { vx: (vx / s) * max, vy: (vy / s) * max };
}

function makeShip(seat: PlayerIndex): Ship {
  const spawn = SPAWNS[seat];
  return {
    x: spawn.x,
    y: spawn.y,
    vx: spawn.vx,
    vy: spawn.vy,
    heading: spawn.heading,
    lives: MAX_LIVES,
    deaths: 0,
    fuel: MAX_FUEL,
    reload: 0,
    respawn: 0,
    invuln: INVULN_TICKS,
    hyperCool: 0,
    hyperHeld: false,
    burn: 0,
  };
}

/** Puts a ship back on its opening orbit, fuelled and briefly untouchable. */
function respawnShip(s: Ship, seat: PlayerIndex): void {
  const spawn = SPAWNS[seat];
  s.x = spawn.x;
  s.y = spawn.y;
  s.vx = spawn.vx;
  s.vy = spawn.vy;
  s.heading = spawn.heading;
  s.fuel = MAX_FUEL;
  s.reload = 0;
  s.invuln = INVULN_TICKS;
  s.hyperCool = 0;
  s.burn = 0;
}

/* ---------------------------------- bot ------------------------------------ */

/** Radii the bot will fly between. Inside the lower one the well gets away from it. */
const BOT_BAND_LO = 150;
const BOT_BAND_HI = 330;
/** Where it waits when there is nobody to chase. The spawn orbit. */
const BOT_ORBIT_R = 250;
/**
 * How far off the rival's radius it flies while closing. The whole of its
 * pursuit: a lower orbit is a faster one, so dropping below a rival you are
 * behind is how you catch them and rising above one you are ahead of is how
 * you let them catch you. Steering at them directly only feeds the star.
 */
const BOT_CHASE_GAP = 60;
/** Inside this much phase it stops manoeuvring and starts shooting, radians. */
const BOT_PHASE_CLOSE = 0.55;
/**
 * And then holds this far off their radius anyway. Two hulls meeting kills
 * both, which is a trade neither side chose; flying a track beside theirs
 * rather than on it keeps the duel a gunnery problem.
 */
const BOT_STANDOFF = 32;
/** Ticks the bot projects its own trajectory ahead, looking for the star. */
const BOT_PROBE_TICKS = 60;
/** Two ticks a probe step: thirty iterations of Euler, which is a rounding cost. */
const BOT_PROBE_DT = 2 / 60;
/** Under this much warning, hyperspace is the only thing left that works. */
const BOT_PANIC_TICKS = 22;
/** Velocity error, units/s, the bot will tolerate before spending fuel on it. */
const BOT_BURN_ERR = 34;
/** It stops correcting the orbit below this, so a real emergency still has fuel. */
const BOT_FUEL_FLOOR = 28;
/**
 * Nose-on-target tolerance for pulling the trigger, radians — on top of the
 * angle the hull itself subtends at that range, which is the honest width of
 * the shot. A far target has to be lined up properly; a close one does not.
 */
const BOT_FIRE_CONE = 0.12;
/** Don't waste a torpedo on a shot whose line passes this close to the star. */
const BOT_STAR_SHADOW = STAR_R + 34;

/* --------------------------------- the def --------------------------------- */

export const spacewar: RealtimeGameDef<SpacewarWorld, SpacewarInput> = {
  kind: "realtime",
  id: "spacewar",
  name: "Orbit",
  tagline: "A star between two ships",
  blurb:
    "Duel in the well of a star that pulls on you and on everything you fire. Momentum never fades and the field wraps, so the winning shot is the one you slingshot — three lives each, and hyperspace when it all goes wrong.",
  estMinutes: 6,

  dt: 1 / 60,
  width: FIELD_W,
  height: FIELD_H,

  createWorld(seed) {
    return {
      tick: 0,
      rng: (seed | 0) === 0 ? 0x9e3779b9 | 0 : seed | 0,
      nextTorpedoId: 1,
      ships: [makeShip(0), makeShip(1)],
      torpedoes: [],
      debris: [],
      over: false,
      winner: null,
    };
  },

  emptyInput() {
    return { left: false, right: false, thrust: false, fire: false, hyper: false };
  },

  step(world, inputs, dt) {
    if (world.over) return world;

    let rng = world.rng;

    const debris: Debris[] = [];
    for (const d of world.debris) {
      const life = d.life - 1;
      if (life <= 0) continue;
      // Wreckage falls too. It's cosmetic, but a spark drifting the wrong way
      // would quietly lie about where the well is.
      const g = gravity(d.x, d.y);
      debris.push({
        x: wrap(d.x + d.vx * dt, FIELD_W),
        y: wrap(d.y + d.vy * dt, FIELD_H),
        vx: d.vx + g.ax * dt,
        vy: d.vy + g.ay * dt,
        life,
      });
    }

    const burst = (x: number, y: number, count: number, spread: number) => {
      for (let i = 0; i < count; i++) {
        rng = nextRng(rng);
        const angle = unit(rng) * Math.PI * 2;
        rng = nextRng(rng);
        const speed = 30 + unit(rng) * spread;
        rng = nextRng(rng);
        debris.push({
          x,
          y,
          vx: Math.cos(angle) * speed,
          vy: Math.sin(angle) * speed,
          life: 12 + Math.floor(unit(rng) * 18),
        });
      }
    };

    const ships: [Ship, Ship] = [{ ...world.ships[0] }, { ...world.ships[1] }];
    /** Deaths are collected and applied once, so a mutual kill costs both seats. */
    const killed: [boolean, boolean] = [false, false];

    for (let i = 0; i < 2; i++) {
      const seat: PlayerIndex = i === 0 ? 0 : 1;
      const s = ships[seat];
      const input = inputs[seat];

      if (s.invuln > 0) s.invuln -= 1;
      if (s.reload > 0) s.reload -= 1;
      if (s.hyperCool > 0) s.hyperCool -= 1;
      if (s.burn > 0) s.burn -= 1;

      if (s.respawn > 0) {
        s.respawn -= 1;
        // Track the key while dead so a held jump doesn't fire on arrival.
        s.hyperHeld = input.hyper;
        if (s.respawn === 0) {
          if (s.lives > 0) respawnShip(s, seat);
          // Out of lives: stay down. The match ends this tick, so it never ticks again.
          else s.respawn = 1;
        }
        continue;
      }

      const turn = (input.right ? 1 : 0) - (input.left ? 1 : 0);
      if (turn !== 0) s.heading = normalizeAngle(s.heading + turn * ROT_SPEED * dt);

      // Hyperspace, on the press edge only. Three draws every time — position,
      // position, and the die that decides whether you arrive at all — so the
      // stream stays in step whatever the outcome.
      if (input.hyper && !s.hyperHeld && s.hyperCool === 0) {
        rng = nextRng(rng);
        const jx = HYPER_MARGIN + unit(rng) * (FIELD_W - HYPER_MARGIN * 2);
        rng = nextRng(rng);
        const jy = HYPER_MARGIN + unit(rng) * (FIELD_H - HYPER_MARGIN * 2);
        rng = nextRng(rng);
        const misjump = unit(rng) < HYPER_FAIL;

        burst(s.x, s.y, 8, 150);
        s.x = jx;
        s.y = jy;
        // You arrive dead in the water. Whatever speed you had is the price.
        s.vx = 0;
        s.vy = 0;
        s.hyperCool = HYPER_COOL_TICKS;
        s.hyperHeld = true;
        s.burn = 0;

        // A failed jump, or one that lands you inside the star, is a death —
        // the star check below catches the second case on its own.
        if (misjump) {
          killed[seat] = true;
          continue;
        }
        burst(s.x, s.y, 8, 150);
      }
      s.hyperHeld = input.hyper;

      const burning = input.thrust && s.fuel > 0;
      if (burning) {
        s.fuel = Math.max(0, s.fuel - FUEL_BURN * dt);
        s.vx += Math.cos(s.heading) * THRUST_ACCEL * dt;
        s.vy += Math.sin(s.heading) * THRUST_ACCEL * dt;
        s.burn = 3;
      } else {
        s.fuel = Math.min(MAX_FUEL, s.fuel + FUEL_REGEN * dt);
      }

      const g = gravity(s.x, s.y);
      s.vx += g.ax * dt;
      s.vy += g.ay * dt;
      const capped = clampSpeed(s.vx, s.vy, MAX_SHIP_SPEED);
      s.vx = capped.vx;
      s.vy = capped.vy;
      s.x = wrap(s.x + s.vx * dt, FIELD_W);
      s.y = wrap(s.y + s.vy * dt, FIELD_H);

      // Into the star. Nothing saves you from this, not even spawn protection.
      if (starDist2(s.x, s.y) < STAR_HAZARD_R ** 2) killed[seat] = true;
    }

    // Firing. New torpedoes don't travel until next tick, so a point-blank shot
    // can't teleport through its target.
    let nextTorpedoId = world.nextTorpedoId;
    const spawned: Torpedo[] = [];
    for (let i = 0; i < 2; i++) {
      const seat: PlayerIndex = i === 0 ? 0 : 1;
      const s = ships[seat];
      if (!inputs[seat].fire || s.respawn > 0 || s.reload > 0 || killed[seat]) continue;
      const cos = Math.cos(s.heading);
      const sin = Math.sin(s.heading);
      s.reload = RELOAD_TICKS;
      spawned.push({
        id: nextTorpedoId++,
        x: wrap(s.x + cos * (SHIP_R + TORPEDO_R + 2), FIELD_W),
        y: wrap(s.y + sin * (SHIP_R + TORPEDO_R + 2), FIELD_H),
        // Momentum is inherited, which is why running away from your own shot
        // is a real thing you can fail to do.
        vx: s.vx + cos * TORPEDO_SPEED,
        vy: s.vy + sin * TORPEDO_SPEED,
        owner: seat,
        life: TORPEDO_LIFE,
      });
    }

    // Torpedo integration, substepped so a slingshot can't tunnel past a ship.
    const torpedoes: Torpedo[] = [];
    for (const t0 of world.torpedoes) {
      const t: Torpedo = { ...t0, life: t0.life - 1 };
      let alive = t.life > 0;

      const speed = Math.sqrt(t.vx * t.vx + t.vy * t.vy);
      const steps = Math.max(1, Math.min(8, Math.ceil((speed * dt) / 5)));
      const sdt = dt / steps;

      for (let i = 0; i < steps && alive; i++) {
        const g = gravity(t.x, t.y);
        t.vx += g.ax * sdt;
        t.vy += g.ay * sdt;
        const capped = clampSpeed(t.vx, t.vy, MAX_TORPEDO_SPEED);
        t.vx = capped.vx;
        t.vy = capped.vy;
        t.x = wrap(t.x + t.vx * sdt, FIELD_W);
        t.y = wrap(t.y + t.vy * sdt, FIELD_H);

        if (starDist2(t.x, t.y) < (STAR_KILL_R + TORPEDO_R) ** 2) {
          burst(t.x, t.y, 3, 90);
          alive = false;
          break;
        }

        // A torpedo only ever answers to the other seat. In a field this small
        // your own shots lap you constantly, and losing to them isn't a duel.
        const seat: PlayerIndex = t.owner === 0 ? 1 : 0;
        const target = ships[seat];
        if (
          !killed[seat] &&
          target.respawn === 0 &&
          target.invuln === 0 &&
          wrapDist2(t.x, t.y, target.x, target.y) < (SHIP_R + TORPEDO_R) ** 2
        ) {
          killed[seat] = true;
          burst(t.x, t.y, 6, 180);
          alive = false;
        }
      }

      if (alive) torpedoes.push(t);
    }
    for (const t of spawned) torpedoes.push(t);

    // Ramming. Costs both seats, which is the only sane reading of two hulls
    // meeting at a combined half-kilometre a second.
    const a = ships[0];
    const b = ships[1];
    if (
      a.respawn === 0 &&
      b.respawn === 0 &&
      a.invuln === 0 &&
      b.invuln === 0 &&
      wrapDist2(a.x, a.y, b.x, b.y) < (SHIP_R * 2) ** 2
    ) {
      killed[0] = true;
      killed[1] = true;
    }

    for (let i = 0; i < 2; i++) {
      const seat: PlayerIndex = i === 0 ? 0 : 1;
      if (!killed[seat]) continue;
      const s = ships[seat];
      if (s.respawn > 0 || s.lives <= 0) continue;
      s.lives -= 1;
      s.deaths += 1;
      s.respawn = RESPAWN_TICKS;
      s.vx = 0;
      s.vy = 0;
      s.burn = 0;
      burst(s.x, s.y, 16, 240);
    }

    const tick = world.tick + 1;
    let over = false;
    let winner: PlayerIndex | null = null;
    const out0 = ships[0].lives <= 0;
    const out1 = ships[1].lives <= 0;
    if (out0 || out1) {
      over = true;
      winner = out0 && out1 ? null : out0 ? 1 : 0;
    } else if (tick >= MATCH_TICKS) {
      // Time called: whoever has more hull left takes it, level is a draw.
      over = true;
      winner =
        ships[0].lives === ships[1].lives ? null : ships[0].lives > ships[1].lives ? 0 : 1;
    }

    return {
      tick,
      rng,
      nextTorpedoId,
      ships,
      torpedoes,
      debris: debris.length > MAX_DEBRIS ? debris.slice(debris.length - MAX_DEBRIS) : debris,
      over,
      winner,
    };
  },

  /**
   * A pilot, not a duellist.
   *
   * Steering at the enemy is the losing move here — the star is between you far
   * more often than not, and anything aimed through it arrives as debris. So
   * the bot has exactly one job it never abandons: hold a circular orbit at its
   * seat's radius. It works out the velocity that orbit wants, burns toward it
   * when the error is worth fuel, and coasts the rest of the time.
   *
   * Coasting is when it fights. With no burn to point the nose at, the nose
   * goes onto a lead on the enemy instead, and the trigger comes down when the
   * shot is on and the star isn't in the way. That is the whole tactic: fly
   * well, shoot what drifts past.
   *
   * Hyperspace is kept for what it is — a one-in-seven chance of dying that
   * leaves you motionless wherever it drops you. It only gets pressed when the
   * projection says the star has it in under `BOT_PANIC_TICKS`.
   */
  bot(world, seat) {
    const coast: SpacewarInput = {
      left: false,
      right: false,
      thrust: false,
      fire: false,
      hyper: false,
    };
    const s = world.ships[seat];
    if (world.over || s.respawn > 0) return coast;

    const rx = s.x - STAR_X;
    const ry = s.y - STAR_Y;
    const r = Math.max(1, Math.sqrt(rx * rx + ry * ry));
    const ux = rx / r;
    const uy = ry / r;
    // The prograde tangent, taken in whichever sense the ship already turns.
    // Reversing that would cost twice the orbital speed to buy nothing.
    const spin = rx * s.vy - ry * s.vx >= 0 ? 1 : -1;
    const tx = -uy * spin;
    const ty = ux * spin;

    // Ballistic projection, no thrust, two ticks a step. It ignores the wrap,
    // which only misreads ships out at the corners — and nothing out there is
    // about to fall into anything.
    let danger = 0;
    {
      let px = s.x;
      let py = s.y;
      let pvx = s.vx;
      let pvy = s.vy;
      for (let i = 2; i <= BOT_PROBE_TICKS; i += 2) {
        const g = gravity(px, py);
        pvx += g.ax * BOT_PROBE_DT;
        pvy += g.ay * BOT_PROBE_DT;
        px += pvx * BOT_PROBE_DT;
        py += pvy * BOT_PROBE_DT;
        if (starDist2(px, py) < (STAR_HAZARD_R + SHIP_R) ** 2) {
          danger = i;
          break;
        }
      }
    }
    if (danger > 0 && danger <= BOT_PANIC_TICKS && s.hyperCool === 0) {
      return { ...coast, hyper: true };
    }

    // The orbit to want. With a rival up, that is a function of *phase*: where
    // they are round the star relative to where this ship is heading. Behind
    // them, drop below and gain on them; ahead of them, rise and let them come.
    // Once the phase is closed, sit a standoff off their track and shoot.
    const foeShip = world.ships[seat === 0 ? 1 : 0];
    let wantR = BOT_ORBIT_R;
    if (foeShip.respawn === 0) {
      const fr = Math.max(1, Math.sqrt((foeShip.x - STAR_X) ** 2 + (foeShip.y - STAR_Y) ** 2));
      const theirR = Math.max(BOT_BAND_LO, Math.min(BOT_BAND_HI, fr));
      const lead =
        normalizeAngle(
          Math.atan2(foeShip.y - STAR_Y, foeShip.x - STAR_X) - Math.atan2(ry, rx)
        ) * spin;
      // The two seats stand off opposite ways, so neither is waiting for the
      // other to move first when they arrive at the same piece of sky.
      const off = seat === 0 ? BOT_STANDOFF : -BOT_STANDOFF;
      wantR =
        Math.abs(lead) < BOT_PHASE_CLOSE
          ? theirR + off
          : theirR + (lead > 0 ? -BOT_CHASE_GAP : BOT_CHASE_GAP);
      wantR = Math.max(BOT_BAND_LO, Math.min(BOT_BAND_HI, wantR));
    }

    // The velocity that orbit wants: circular speed along the tangent, plus a
    // radial term that walks the radius toward it. Falling in overrides both —
    // get the nose out and burn everything.
    const circular = Math.sqrt(MU / r);
    const closing = Math.max(-95, Math.min(95, (wantR - r) * 1.5));
    const wantVx = danger > 0 ? tx * circular * 1.15 + ux * 170 : tx * circular + ux * closing;
    const wantVy = danger > 0 ? ty * circular * 1.15 + uy * 170 : ty * circular + uy * closing;
    const errX = wantVx - s.vx;
    const errY = wantVy - s.vy;
    const err = Math.sqrt(errX * errX + errY * errY);
    const correcting = err > BOT_BURN_ERR && (danger > 0 || s.fuel > BOT_FUEL_FLOOR);

    // The lead. A torpedo carries the ship's own momentum, so the shot's
    // relative velocity is the nose at TORPEDO_SPEED and the lead is a
    // straight-line one; gravity bends it, and that is a miss the bot earns.
    const relX = wrapDelta(foeShip.x - s.x, FIELD_W);
    const relY = wrapDelta(foeShip.y - s.y, FIELD_H);
    const range = Math.sqrt(relX * relX + relY * relY);
    const flight = Math.min(range / TORPEDO_SPEED, TORPEDO_LIFE / 120);
    const aimX = relX + (foeShip.vx - s.vx) * flight;
    const aimY = relY + (foeShip.vy - s.vy) * flight;
    const aimAngle = Math.atan2(aimY, aimX);

    // Burning wins the nose when there is a burn; the gun gets it otherwise.
    const want = correcting ? Math.atan2(errY, errX) : aimAngle;
    const delta = normalizeAngle(want - s.heading);

    // Would this shot be eaten by the star? Distance from the star to the line
    // of fire, but only while the star is actually in front and short of the
    // target — the wrap makes anything beyond that a guess not worth making.
    const ax = Math.cos(s.heading);
    const ay = Math.sin(s.heading);
    const alongStar = (STAR_X - s.x) * ax + (STAR_Y - s.y) * ay;
    const shaded =
      alongStar > 0 &&
      alongStar < range &&
      Math.abs((STAR_X - s.x) * ay - (STAR_Y - s.y) * ax) < BOT_STAR_SHADOW;

    return {
      left: delta < -0.03,
      right: delta > 0.03,
      thrust: correcting && Math.abs(delta) < 0.3,
      fire:
        s.reload === 0 &&
        foeShip.respawn === 0 &&
        foeShip.invuln === 0 &&
        !shaded &&
        Math.abs(normalizeAngle(aimAngle - s.heading)) <
          BOT_FIRE_CONE + Math.atan2(SHIP_R, Math.max(range, SHIP_R)),
      hyper: false,
    };
  },

  result(world) {
    return world.over ? { over: true, winner: world.winner } : { over: false };
  },

  /**
   * The guest flies its own ship, so snapping it to a snapshot twenty times a
   * second turns every burn into a stutter. Take the host's world for the star,
   * the torpedoes, the score — everything that decides the match — and keep the
   * viewer's own hull where their own input just put it.
   */
  reconcile(predicted, authoritative, viewer) {
    const auth = authoritative.ships[viewer];
    const pred = predicted.ships[viewer];

    // Anything that means the host and the prediction disagree about *which
    // life we're on* — or a jump the prediction hasn't seen — has to snap.
    const diverged =
      auth.respawn > 0 ||
      pred.respawn > 0 ||
      auth.lives !== pred.lives ||
      auth.deaths !== pred.deaths ||
      wrapDist2(auth.x, auth.y, pred.x, pred.y) > 140 ** 2;
    if (diverged) return authoritative;

    const ships: [Ship, Ship] = [authoritative.ships[0], authoritative.ships[1]];
    ships[viewer] = {
      ...auth,
      x: pred.x,
      y: pred.y,
      vx: pred.vx,
      vy: pred.vy,
      heading: pred.heading,
      fuel: pred.fuel,
      hyperHeld: pred.hyperHeld,
      burn: pred.burn,
    };
    return { ...authoritative, ships };
  },

  statusFor(world, viewer) {
    if (world.over) {
      if (world.winner === null) return "Both ships lost — a draw.";
      return world.winner === viewer ? "The field is yours." : "You're out of hulls.";
    }
    const me = world.ships[viewer];
    if (me.respawn > 0) return `Rebuilding in ${Math.ceil(me.respawn / 60)}…`;
    const them = world.ships[viewer === 0 ? 1 : 0];
    if (me.fuel < MAX_FUEL * 0.15) return "Fuel low — coast and let it refill.";
    return `${me.lives} ${me.lives === 1 ? "hull" : "hulls"} left · opponent has ${them.lives}`;
  },
};
