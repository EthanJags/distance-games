import type { GameResult, RealtimeGameDef, Seat } from "@/games/types";

/**
 * Salvo — Missile Command where the incoming barrage is another player.
 *
 * Everything here is pure: no `Math.random`, no clock, no mutation of the world
 * it was handed. Ids for missiles and blasts come from a counter in the world,
 * and the only chance in the game — launch speed jitter, the city row's offsets —
 * pulls from an xorshift threaded through the world and seeded by the server.
 *
 * The shape of the game: two weapons draw on one slowly-refilling magazine, so
 * every interceptor you spend is an attack you didn't launch. A blast kills any
 * enemy missile it touches and each kill detonates the wreck, so one interceptor
 * placed in front of a tight salvo can take the whole thing.
 */

/* ---- field --------------------------------------------------------------- */

export const FIELD_W = 960;
export const FIELD_H = 560;
/** Top of the ground band. Cities and silos stand on this line. */
export const GROUND_Y = 496;

export const CITY_COUNT = 5;
export const CITY_W = 44;
export const CITY_H = 26;

export const SILO_W = 48;
export const SILO_H = 30;
/** Silo centres. Seat 0 holds the left edge, seat 1 the right. */
export const SILO_X: readonly [number, number] = [54, FIELD_W - 54];
/** Missiles leave from the silo roof. */
export const SILO_Y = GROUND_Y - SILO_H;

/** Seat 0's row, left to right. Seat 1's is the mirror of it. */
const CITY_FIRST = 150;
const CITY_SPACING = 70;
const CITY_JITTER = 9;

/* ---- magazine ------------------------------------------------------------ */

export const AMMO_MAX = 12;
export const ATTACK_COST = 3;
export const INTERCEPT_COST = 1;
/** One shell every two thirds of a second. Scarcity is the tactical layer. */
export const AMMO_REGEN_TICKS = 40;
/** Ticks between launches from one silo, whatever the weapon. */
export const LAUNCH_COOLDOWN = 10;

/* ---- ordnance ------------------------------------------------------------ */

/** Slow enough to be seen coming and shot down — that's the whole duel. */
const ATTACK_SPEED = 118;
const INTERCEPT_SPEED = 460;
/** Fraction either side of nominal, so a salvo spreads out in flight. */
const SPEED_JITTER = 0.12;

export const BLAST_R_ATTACK = 46;
export const BLAST_R_INTERCEPT = 66;
/** A wreck detonates smaller than the interceptor that killed it. */
export const BLAST_R_CHAIN = 54;

const BLAST_GROW = 16;
const BLAST_HOLD = 6;
const BLAST_FADE = 14;
/** Ticks a detonation stays on the field, growing then collapsing. */
export const BLAST_LIFE = BLAST_GROW + BLAST_HOLD + BLAST_FADE;

/** Three minutes. Regen plus this ceiling means a match always terminates. */
export const MATCH_TICKS = 60 * 180;

/* ---- types --------------------------------------------------------------- */

export type MissileKind = "attack" | "intercept";

export type MissilesInput = {
  /** Crosshair in field coordinates — the stage un-projects the pointer. */
  aimX: number;
  aimY: number;
  /** Launch a missile at the crosshair. Read on the press, not while held. */
  attack: boolean;
  intercept: boolean;
};

export type Missile = {
  id: number;
  owner: Seat;
  kind: MissileKind;
  /** Launch point, kept so the renderer can draw the whole trail. */
  sx: number;
  sy: number;
  x: number;
  y: number;
  /** The designated point. The missile detonates on reaching it. */
  tx: number;
  ty: number;
  vx: number;
  vy: number;
};

export type Blast = {
  id: number;
  owner: Seat;
  x: number;
  y: number;
  /** Ticks since detonation. */
  age: number;
  /** Radius this tick. Collision and the renderer read the same number. */
  r: number;
  maxR: number;
  /**
   * Whether this detonation burns cities. Only a warhead that reaches the point
   * it was designated does. An interceptor — and the wreck it chains off — kills
   * missiles and nothing else, so shooting a salvo down over the enemy's row
   * isn't a backdoor way to level it.
   */
  razes: boolean;
};

export type City = { x: number; alive: boolean };

export type Battery = {
  ammo: number;
  /** Ticks until the next shell is racked. */
  regen: number;
  /** Ticks until this silo may launch again. */
  cooldown: number;
  /** This seat's crosshair. Stored so a guest can keep its own locally. */
  aimX: number;
  aimY: number;
  /** Last tick's buttons, so a held button launches once. */
  attackHeld: boolean;
  interceptHeld: boolean;
};

export type MissilesWorld = {
  tick: number;
  /** xorshift32 state. Never zero. */
  rng: number;
  /** Ids for missiles and blasts alike. In the world, never in a module. */
  nextId: number;
  /** Ticks left in the match. Running out settles it on cities standing. */
  timeLeft: number;
  cities: [City[], City[]];
  batteries: [Battery, Battery];
  missiles: Missile[];
  blasts: Blast[];
  over: boolean;
  winner: Seat | null;
};

/* ---- helpers ------------------------------------------------------------- */

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

/** One xorshift32 round. Kept in the world so both peers stay in lockstep. */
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

/** The stage sends field coordinates; the engine only keeps them on the map. */
function aimAxis(raw: number | undefined, fallback: number, lo: number, hi: number): number {
  if (typeof raw !== "number" || !Number.isFinite(raw)) return fallback;
  return clamp(raw, lo, hi);
}

/** Grow to full, hold, collapse. All in ticks — never in wall-clock. */
function blastRadius(age: number, maxR: number): number {
  if (age <= BLAST_GROW) return (maxR * age) / BLAST_GROW;
  const fading = age - BLAST_GROW - BLAST_HOLD;
  if (fading <= 0) return maxR;
  return maxR * (1 - fading / BLAST_FADE);
}

/** Circle against the city's footprint, via the nearest point on the box. */
function blastHitsCity(bx: number, by: number, r: number, cx: number): boolean {
  const nx = clamp(bx, cx - CITY_W / 2, cx + CITY_W / 2);
  const ny = clamp(by, GROUND_Y - CITY_H, GROUND_Y);
  const dx = bx - nx;
  const dy = by - ny;
  return dx * dx + dy * dy <= r * r;
}

export function standing(cities: readonly City[]): number {
  let n = 0;
  for (const c of cities) if (c.alive) n += 1;
  return n;
}

function makeBattery(aimX: number): Battery {
  return {
    ammo: AMMO_MAX,
    regen: AMMO_REGEN_TICKS,
    cooldown: 0,
    // Open over your own row: the first thing you'll want is to defend it.
    aimX,
    aimY: GROUND_Y - 110,
    attackHeld: false,
    interceptHeld: false,
  };
}

/* ---- bot ----------------------------------------------------------------- */

/**
 * Shells the bot will not spend on the enemy row. Both weapons draw on one
 * magazine, so a battery that attacks with everything is a battery that watches
 * the answering salvo land. Three is one interceptor plus the change to chain
 * off it.
 */
const BOT_RESERVE = 2;
/** Ticks of slack it wants between meeting a warhead and that warhead landing. */
const BOT_INTERCEPT_MARGIN = 14;
/** A threat this close to a point it has already fired at counts as answered. */
const BOT_COVERED_R = BLAST_R_INTERCEPT * 0.8;
/**
 * Its reflex, in ticks between decisions — and the thing that makes it losable.
 * A battery that reads the field every tick answers every warhead ever fired at
 * it, because an interceptor is a third the price and three times the speed;
 * two of those never take a city off each other. At this rate it can only start
 * one shell every third of a second, so warheads arriving together outrun it.
 * That is the shape of the attack a player has to find.
 */
const BOT_REACT_TICKS = 26;
/**
 * Seats are pushed apart on both clocks below. Two batteries reacting on the
 * same ticks and opening fire in the same instants is a metronome, not a duel:
 * every salvo meets a fully-stocked magazine and nothing ever gets through.
 */
const BOT_SEAT_PHASE = 9;
/** It won't commit to a warhead further out than this. Seconds of its flight left. */
const BOT_ENGAGE_SECONDS = 1.35;
/**
 * Attacks come in bursts on this cycle rather than one shell at a time. One
 * blast kills every missile it touches, so warheads dribbled at a single point
 * cost the defence one shell for three of yours; the salvo has to be spread
 * across the row *and* land together, or it is just a queue of free targets.
 *
 * Landing together is what the window is for. The far end of a row is nearly
 * two and a half seconds further out than the near end, so the burst opens on
 * the far cities and walks inward, each warhead launched late enough by exactly
 * the flight time it saves.
 */
const BOT_SALVO_PERIOD = 400;
/** Ticks either side of a warhead's ideal launch moment that will still do. */
const BOT_SALVO_SLOT = 5;

/* ---- the game ------------------------------------------------------------ */

export const missiles: RealtimeGameDef<MissilesWorld, MissilesInput> = {
  kind: "realtime",
  id: "missiles",
  name: "Salvo",
  tagline: "Five cities, one magazine",
  blurb:
    "Missile Command played against a person. Lob slow warheads at their cities and burn interceptors to stop theirs — one blast chains into every missile it catches, so a well-placed shot eats a whole salvo. Last row of cities standing wins.",
  estMinutes: 6,

  dt: 1 / 60,
  width: FIELD_W,
  height: FIELD_H,

  createWorld(seed) {
    let rng = (seed | 0) === 0 ? 0x9e3779b9 | 0 : seed | 0;
    const cities: [City[], City[]] = [[], []];
    for (let i = 0; i < CITY_COUNT; i++) {
      rng = nextRng(rng);
      const x = CITY_FIRST + i * CITY_SPACING + (unit(rng) - 0.5) * 2 * CITY_JITTER;
      cities[0].push({ x, alive: true });
      // Mirrored, so neither seat gets the easier row to defend.
      cities[1].push({ x: FIELD_W - x, alive: true });
    }

    const mid = Math.floor(CITY_COUNT / 2);
    return {
      tick: 0,
      rng,
      nextId: 1,
      timeLeft: MATCH_TICKS,
      cities,
      batteries: [makeBattery(cities[0][mid].x), makeBattery(cities[1][mid].x)],
      missiles: [],
      blasts: [],
      over: false,
      winner: null,
    };
  },

  emptyInput() {
    return { aimX: FIELD_W / 2, aimY: GROUND_Y - 110, attack: false, intercept: false };
  },

  step(world, inputs, dt) {
    // A finished match holds its last frame. Returning the same world is pure.
    if (world.over) return world;

    let rng = world.rng;
    let nextId = world.nextId;

    const batteries: [Battery, Battery] = [{ ...world.batteries[0] }, { ...world.batteries[1] }];
    const cities: [City[], City[]] = [
      world.cities[0].map((c) => ({ ...c })),
      world.cities[1].map((c) => ({ ...c })),
    ];

    // --- batteries: aim, regen, launches ---------------------------------
    const spawned: Missile[] = [];
    for (const seat of [0, 1] as const) {
      const b = batteries[seat];
      const input = inputs[seat];

      b.aimX = aimAxis(input?.aimX, b.aimX, 6, FIELD_W - 6);
      b.aimY = aimAxis(input?.aimY, b.aimY, 6, GROUND_Y);

      if (b.cooldown > 0) b.cooldown -= 1;
      if (b.ammo < AMMO_MAX) {
        b.regen -= 1;
        if (b.regen <= 0) {
          b.ammo += 1;
          b.regen = AMMO_REGEN_TICKS;
        }
      } else {
        b.regen = AMMO_REGEN_TICKS;
      }

      // Edge-triggered: a held button is one launch, so leaning on the mouse
      // can't empty the magazine while you're still lining the shot up.
      const wantAttack = input?.attack === true;
      const wantIntercept = input?.intercept === true;
      const pressAttack = wantAttack && !b.attackHeld;
      const pressIntercept = wantIntercept && !b.interceptHeld;
      b.attackHeld = wantAttack;
      b.interceptHeld = wantIntercept;

      // Interception wins a tie: it's the reflex, and it's the cheaper shell.
      const kind: MissileKind | null =
        b.cooldown > 0
          ? null
          : pressIntercept && b.ammo >= INTERCEPT_COST
            ? "intercept"
            : pressAttack && b.ammo >= ATTACK_COST
              ? "attack"
              : null;
      if (kind === null) continue;

      rng = nextRng(rng);
      const nominal = kind === "attack" ? ATTACK_SPEED : INTERCEPT_SPEED;
      const speed = nominal * (1 + (unit(rng) - 0.5) * 2 * SPEED_JITTER);
      const sx = SILO_X[seat];
      const dx = b.aimX - sx;
      const dy = b.aimY - SILO_Y;
      // sqrt rather than hypot: exact under IEEE, so both peers agree bit for bit.
      const len = Math.sqrt(dx * dx + dy * dy) || 1;

      spawned.push({
        id: nextId++,
        owner: seat,
        kind,
        sx,
        sy: SILO_Y,
        x: sx,
        y: SILO_Y,
        tx: b.aimX,
        ty: b.aimY,
        vx: (dx / len) * speed,
        vy: (dy / len) * speed,
      });
      b.ammo -= kind === "attack" ? ATTACK_COST : INTERCEPT_COST;
      b.cooldown = LAUNCH_COOLDOWN;
    }

    // --- flight ------------------------------------------------------------
    const flying: Missile[] = [];
    const fresh: Blast[] = [];
    for (const m0 of world.missiles) {
      const m: Missile = { ...m0, x: m0.x + m0.vx * dt, y: m0.y + m0.vy * dt };
      // Arrived the moment it stops closing on its designated point.
      if ((m.tx - m.x) * m.vx + (m.ty - m.y) * m.vy <= 0) {
        fresh.push({
          id: nextId++,
          owner: m.owner,
          x: m.tx,
          y: m.ty,
          age: 0,
          r: 0,
          maxR: m.kind === "attack" ? BLAST_R_ATTACK : BLAST_R_INTERCEPT,
          razes: m.kind === "attack",
        });
        continue;
      }
      flying.push(m);
    }
    for (const m of spawned) flying.push(m);

    // --- detonations -------------------------------------------------------
    const blasts: Blast[] = [];
    for (const b of world.blasts) {
      const age = b.age + 1;
      if (age > BLAST_LIFE) continue;
      blasts.push({ ...b, age, r: blastRadius(age, b.maxR) });
    }

    const killed = flying.map(() => false);
    for (const b of blasts) {
      const foe: Seat = b.owner === 0 ? 1 : 0;
      for (let i = 0; i < flying.length; i++) {
        if (killed[i]) continue;
        const m = flying[i];
        if (m.owner !== foe) continue;
        const dx = m.x - b.x;
        const dy = m.y - b.y;
        if (dx * dx + dy * dy > b.r * b.r) continue;
        killed[i] = true;
        // The wreck detonates too, and that blast can take the next missile in
        // the salvo. The chain is the reason to hold interceptors for a cluster.
        fresh.push({
          id: nextId++,
          owner: b.owner,
          x: m.x,
          y: m.y,
          age: 0,
          r: 0,
          maxR: BLAST_R_CHAIN,
          razes: false,
        });
      }
      if (!b.razes) continue;
      // A warhead only ever burns the other side's row — no friendly fire, so a
      // shot that lands short of the line does nothing at all.
      for (const c of cities[foe]) {
        if (c.alive && blastHitsCity(b.x, b.y, b.r, c.x)) c.alive = false;
      }
    }

    // Fresh blasts join at radius zero: they kill from next tick, which is what
    // keeps a chain from resolving instantly and unboundedly inside one tick.
    for (const b of fresh) blasts.push(b);

    const timeLeft = world.timeLeft - 1;
    const left0 = standing(cities[0]);
    const left1 = standing(cities[1]);

    let over = false;
    let winner: Seat | null = null;
    if (left0 === 0 || left1 === 0) {
      over = true;
      winner = left0 === 0 && left1 === 0 ? null : left0 === 0 ? 1 : 0;
    } else if (timeLeft <= 0) {
      over = true;
      winner = left0 === left1 ? null : left0 > left1 ? 0 : 1;
    }

    return {
      tick: world.tick + 1,
      rng,
      nextId,
      timeLeft: timeLeft < 0 ? 0 : timeLeft,
      cities,
      batteries,
      missiles: flying.filter((_, i) => !killed[i]),
      blasts,
      over,
      winner,
    };
  },

  /**
   * Nothing here is flown, so the bot is entirely a spending decision: which
   * warhead is worth an interceptor, and what is left over for their row.
   *
   * Defence comes first and is filtered hard. A warhead only earns a shell if
   * it would actually raze a city still standing, if the interceptor can be at
   * the meeting point before the warhead reaches its own, and if the bot hasn't
   * already put a shell in front of it — that last one is what stops a tight
   * salvo draining the magazine three times over.
   *
   * Attacks come out of what's above `BOT_RESERVE`, and go to the midpoint
   * between two neighbouring cities when the row offers one, because a warhead
   * is wide enough to take both. That is the whole of its cleverness.
   *
   * Launches are edge-triggered, and a launch sets a cooldown; pressing only
   * while the silo is ready is therefore also how the button gets released.
   */
  bot(world, seat, tick) {
    const foe: Seat = seat === 0 ? 1 : 0;
    const b = world.batteries[seat];
    const hold: MissilesInput = { aimX: b.aimX, aimY: b.aimY, attack: false, intercept: false };
    if (world.over || b.cooldown > 0 || b.ammo < INTERCEPT_COST) return hold;
    const clock = tick + seat * BOT_SEAT_PHASE;
    if (clock % BOT_REACT_TICKS !== 0) return hold;

    const sx = SILO_X[seat];
    const mine = world.cities[seat];

    /* --- defence --------------------------------------------------------- */
    let bestX = 0;
    let bestY = 0;
    let soonest = Infinity;
    for (const m of world.missiles) {
      if (m.owner !== foe || m.kind !== "attack") continue;

      const speed = Math.sqrt(m.vx * m.vx + m.vy * m.vy) || 1;
      const lands = Math.sqrt((m.tx - m.x) ** 2 + (m.ty - m.y) ** 2) / speed;
      // Still a long way out: leave it, and leave the magazine alone with it.
      if (lands > BOT_ENGAGE_SECONDS || lands >= soonest) continue;
      // A warhead falling on ground nobody lives on can be left alone.
      if (!mine.some((c) => c.alive && blastHitsCity(m.tx, m.ty, BLAST_R_ATTACK, c.x))) continue;

      // Where to meet it. Two passes of "guess the flight time, look where the
      // warhead is by then" converges plenty when both fly straight lines.
      let flight = Math.sqrt((m.x - sx) ** 2 + (m.y - SILO_Y) ** 2) / INTERCEPT_SPEED;
      let px = m.x;
      let py = m.y;
      for (let i = 0; i < 2; i++) {
        px = m.x + m.vx * flight;
        py = m.y + m.vy * flight;
        flight = Math.sqrt((px - sx) ** 2 + (py - SILO_Y) ** 2) / INTERCEPT_SPEED;
      }
      // Too late to be worth the shell.
      if (flight + BOT_INTERCEPT_MARGIN / 60 > lands) continue;
      // Already answered: a shell of its own is on the way to that same point.
      const covered = world.missiles.some(
        (o) =>
          o.owner === seat &&
          o.kind === "intercept" &&
          (o.tx - px) ** 2 + (o.ty - py) ** 2 < BOT_COVERED_R ** 2
      );
      if (covered) continue;

      soonest = lands;
      bestX = px;
      bestY = py;
    }

    if (soonest < Infinity) {
      return { aimX: bestX, aimY: clamp(bestY, 6, GROUND_Y), attack: false, intercept: true };
    }

    /* --- attack ---------------------------------------------------------- */
    if (b.ammo < ATTACK_COST + BOT_RESERVE) return hold;

    const theirs = world.cities[foe];
    const groundY = GROUND_Y - CITY_H / 2;

    // Aim points worth a warhead: every pair of neighbours one blast covers,
    // then whatever is left standing alone. A pair is two cities for the price
    // of one and always goes first.
    const aims: number[] = [];
    for (let i = 0; i < theirs.length; i++) {
      if (!theirs[i].alive) continue;
      for (let j = i + 1; j < theirs.length; j++) {
        if (!theirs[j].alive) continue;
        const mid = (theirs[i].x + theirs[j].x) / 2;
        if (
          blastHitsCity(mid, groundY, BLAST_R_ATTACK, theirs[i].x) &&
          blastHitsCity(mid, groundY, BLAST_R_ATTACK, theirs[j].x)
        ) {
          aims.push(mid);
        }
      }
    }
    const paired = aims.length;
    for (const c of theirs) {
      if (!c.alive) continue;
      if (!aims.some((a) => Math.abs(a - c.x) < CITY_W)) aims.push(c.x);
    }
    if (aims.length === 0) return hold;

    // Whose moment is it? Each aim point wants launching `slowest - its own
    // flight` into the window, so everything arrives at once.
    const flight = aims.map(
      (a) => Math.sqrt((a - sx) ** 2 + (groundY - SILO_Y) ** 2) / ATTACK_SPEED
    );
    const slowest = Math.max(...flight);
    const phase = (clock + seat * (BOT_SALVO_PERIOD / 2)) % BOT_SALVO_PERIOD;
    let pick = -1;
    let nearest = Infinity;
    for (let i = 0; i < aims.length; i++) {
      // Pairs are worth twice a single, so a single never displaces one whose
      // moment this also is.
      const gap = Math.abs(phase - Math.round((slowest - flight[i]) * 60)) + (i < paired ? 0 : 1);
      if (gap < nearest) {
        nearest = gap;
        pick = i;
      }
    }
    if (nearest > BOT_SALVO_SLOT) return hold;

    return { aimX: aims[pick], aimY: groundY, attack: true, intercept: false };
  },

  result(world): GameResult {
    return world.over ? { over: true, winner: world.winner } : { over: false };
  },

  /**
   * Nothing here is steered. A player designates points; the missiles fly
   * themselves. So unlike Pong or Standoff there's no local entity whose
   * position would rubber-band, and the guest takes the host's world whole —
   * missiles, blasts, cities, the clock, all of it.
   *
   * The two exceptions are the parts that live under the player's hand. The
   * crosshair is pure local input and must never lag it. Ammo takes the lower
   * of the two counts, so a launch reads as spent the instant you make it and
   * the host's number catches up; a dropped input heals at the cap rather than
   * leaving the readout permanently generous.
   */
  reconcile(predicted, authoritative, viewer) {
    const auth = authoritative.batteries[viewer];
    const pred = predicted.batteries[viewer];
    const batteries: [Battery, Battery] = [
      authoritative.batteries[0],
      authoritative.batteries[1],
    ];
    batteries[viewer] = {
      ...auth,
      aimX: pred.aimX,
      aimY: pred.aimY,
      ammo: Math.min(pred.ammo, auth.ammo),
    };
    return { ...authoritative, batteries };
  },

  statusFor(world, viewer) {
    const foe: Seat = viewer === 0 ? 1 : 0;
    if (world.over) {
      if (world.winner === null) return "A draw — both rows still standing.";
      return world.winner === viewer ? "Their last city is gone." : "Your last city is gone.";
    }
    const mine = standing(world.cities[viewer]);
    const theirs = standing(world.cities[foe]);
    if (mine === 1) return "One city left — hold it.";
    return `${mine} cities standing · ${theirs} of theirs`;
  },
};
