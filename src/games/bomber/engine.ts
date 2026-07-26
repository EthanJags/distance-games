import type { GameResult, PlayerIndex, RealtimeGameDef, Seat } from "@/games/types";

/* ------------------------------------------------------------------ *
 * Fuse — a two-player Bomberman duel.
 *
 * Everything here is pure: no Math.random, no clock, no module state
 * that changes. Both peers run `step` sixty times a second on their own
 * machine, so a single stray random or a shared counter shows up as the
 * two screens quietly disagreeing about who is still alive.
 *
 * Two things need care that pong doesn't have: the tile grid and the
 * bomb list are containers, so every tick copies them rather than
 * writing into the world it was handed. Bomb ids come from a counter in
 * the world. Chance — soft-block layout, what drops out of one — pulls
 * from the world's xorshift.
 * ------------------------------------------------------------------ */

/* ---- field -------------------------------------------------------------- */

/** Odd on both axes, so the pillar lattice lands inside the border. */
export const COLS = 15;
export const ROWS = 11;
export const CELL = 48;

export const ARENA_W = COLS * CELL;
export const ARENA_H = ROWS * CELL;
/** Band above the arena for names, lives and the sudden-death clock. */
export const HUD_H = 64;

export const FIELD_W = ARENA_W;
export const FIELD_H = ARENA_H + HUD_H;

export const EMPTY = 0;
export const SOFT = 1;
export const HARD = 2;
export type Tile = typeof EMPTY | typeof SOFT | typeof HARD;

/** Top-left and bottom-right, mirrored so neither seat gets a better corner. */
export const SPAWN_CELLS: readonly [number, number][] = [
  [1, 1],
  [COLS - 2, ROWS - 2],
];

/* ---- tuning ------------------------------------------------------------- */

/** Half-width of the bomber's box. Well under half a cell, so corridors are loose. */
export const PLAYER_R = 15;

export const MAX_LIVES = 3;
export const START_BOMBS = 1;
export const START_RADIUS = 2;
export const MAX_BOMBS = 6;
export const MAX_RADIUS = 7;
export const MAX_BOOTS = 3;

export const FUSE_TICKS = 144; // 2.4s
export const FLAME_TICKS = 24; // 0.4s
export const RESPAWN_TICKS = 96;
export const INVULN_TICKS = 96;

/** Ticks before the walls start coming in. A stalemate has to be impossible. */
export const SUDDEN_START = 60 * 75;
/** One block per this many ticks, once it starts. */
export const SUDDEN_INTERVAL = 10;

const BASE_SPEED = 122;
const SPEED_STEP = 30;
/** Lane centring runs a little faster than walking so turns feel eager. */
const NUDGE_FACTOR = 1.4;
/** Collision substep, in pixels. Nothing may tunnel a 48px cell. */
const SUBSTEP = 4;

const SOFT_DENSITY = 0.76;
const POWERUP_CHANCE = 0.34;

/* ---- types -------------------------------------------------------------- */

/** Four-way movement plus one button. Nothing here needs a pointer. */
export type BomberInput = {
  up: boolean;
  down: boolean;
  left: boolean;
  right: boolean;
  drop: boolean;
};

export type PowerKind = "bomb" | "fire" | "speed";

export type Powerup = { cx: number; cy: number; kind: PowerKind };

export type Bomb = {
  id: number;
  cx: number;
  cy: number;
  owner: PlayerIndex;
  /** Ticks until it goes off. Never a wall-clock deadline. */
  fuse: number;
  /** Snapshotted at drop time, so a later pickup doesn't grow a live bomb. */
  radius: number;
  /**
   * Seats currently allowed to walk through it. Set for the owner at drop —
   * you're standing on the thing — and cleared the moment they step off.
   */
  pass: [boolean, boolean];
};

/** `axis`: 0 the blast centre, 1 a horizontal arm, 2 a vertical arm. */
export type Flame = { cx: number; cy: number; life: number; axis: 0 | 1 | 2 };

export type Bomber = {
  /** Centre of the box, in arena pixels. Movement is continuous, not cell-snapped. */
  x: number;
  y: number;
  /** 0 up, 1 right, 2 down, 3 left. */
  facing: 0 | 1 | 2 | 3;
  lives: number;
  deaths: number;
  /** Concurrent bombs allowed. */
  bombCap: number;
  radius: number;
  /** Speed pickups collected. */
  boots: number;
  /** Ticks of spawn protection left. Flames pass through; a dropped wall doesn't. */
  invuln: number;
  /** Ticks until respawn. Greater than zero means down. */
  respawn: number;
  /** Previous frame's drop button, for edge detection. */
  dropHeld: boolean;
};

export type BomberWorld = {
  tick: number;
  /** xorshift32 state. Never zero. */
  rng: number;
  nextBombId: number;
  /** Row-major, `COLS * ROWS` long. Copied every tick — never written in place. */
  tiles: Tile[];
  bombers: [Bomber, Bomber];
  bombs: Bomb[];
  flames: Flame[];
  powerups: Powerup[];
  /** How many walls sudden death has already dropped. */
  closing: number;
  over: boolean;
  winner: PlayerIndex | null;
};

const NO_INPUT: BomberInput = {
  up: false,
  down: false,
  left: false,
  right: false,
  drop: false,
};

/* ---- prng --------------------------------------------------------------- */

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

/* ---- grid --------------------------------------------------------------- */

export function cellIndex(cx: number, cy: number): number {
  return cy * COLS + cx;
}

/** Which cell a pixel coordinate falls in, clamped to the grid. */
export function cellOf(v: number): number {
  const c = Math.floor(v / CELL);
  return c < 0 ? 0 : c > COLS - 1 ? COLS - 1 : c;
}

/** Centre of the lane a coordinate sits in — the target the corner nudge aims at. */
function laneCentre(v: number): number {
  return Math.floor(v / CELL) * CELL + CELL / 2;
}

const DIRS: readonly [number, number][] = [
  [0, -1],
  [1, 0],
  [0, 1],
  [-1, 0],
];

/**
 * Inward clockwise order over the interior. Sudden death walks this list, so
 * the arena closes as a spiral rather than filling in from nowhere. Module
 * level but frozen at import: a constant, not state.
 */
function buildSpiral(): number[] {
  const out: number[] = [];
  let x0 = 1;
  let y0 = 1;
  let x1 = COLS - 2;
  let y1 = ROWS - 2;
  while (x0 <= x1 && y0 <= y1) {
    for (let x = x0; x <= x1; x++) out.push(cellIndex(x, y0));
    for (let y = y0 + 1; y <= y1; y++) out.push(cellIndex(x1, y));
    if (y1 > y0) for (let x = x1 - 1; x >= x0; x--) out.push(cellIndex(x, y1));
    if (x1 > x0) for (let y = y1 - 1; y > y0; y--) out.push(cellIndex(x0, y));
    x0++;
    y0++;
    x1--;
    y1--;
  }
  return out;
}

export const SPIRAL: readonly number[] = buildSpiral();

/** Ticks from the opening whistle until the last interior cell is walled off. */
export const SUDDEN_END = SUDDEN_START + SPIRAL.length * SUDDEN_INTERVAL;

/* ---- collision ---------------------------------------------------------- */

function solidAt(tiles: Tile[], bombs: Bomb[], seat: Seat, cx: number, cy: number): boolean {
  if (cx < 0 || cy < 0 || cx >= COLS || cy >= ROWS) return true;
  if (tiles[cellIndex(cx, cy)] !== EMPTY) return true;
  for (const b of bombs) {
    if (b.cx === cx && b.cy === cy && !b.pass[seat]) return true;
  }
  return false;
}

/** The bomber's box against the grid. The epsilon keeps a flush edge from counting. */
function blocked(tiles: Tile[], bombs: Bomb[], seat: Seat, x: number, y: number): boolean {
  const r = PLAYER_R - 0.02;
  const c0 = Math.floor((x - r) / CELL);
  const c1 = Math.floor((x + r) / CELL);
  const r0 = Math.floor((y - r) / CELL);
  const r1 = Math.floor((y + r) / CELL);
  for (let cy = r0; cy <= r1; cy++) {
    for (let cx = c0; cx <= c1; cx++) {
      if (solidAt(tiles, bombs, seat, cx, cy)) return true;
    }
  }
  return false;
}

function overlapsCell(x: number, y: number, cx: number, cy: number): boolean {
  const r = PLAYER_R - 0.02;
  return (
    x - r < (cx + 1) * CELL && x + r > cx * CELL && y - r < (cy + 1) * CELL && y + r > cy * CELL
  );
}

/** Walks one axis in small steps and stops at the first blocked one. */
function slide(
  tiles: Tile[],
  bombs: Bomb[],
  seat: Seat,
  x: number,
  y: number,
  dx: number,
  dy: number,
  dist: number
): [number, number] {
  const steps = Math.max(1, Math.ceil(dist / SUBSTEP));
  const inc = dist / steps;
  let px = x;
  let py = y;
  for (let i = 0; i < steps; i++) {
    const nx = px + dx * inc;
    const ny = py + dy * inc;
    if (blocked(tiles, bombs, seat, nx, ny)) break;
    px = nx;
    py = ny;
  }
  return [px, py];
}

/**
 * The corner nudge, and the reason the original feels good. Moving along one
 * axis pulls you toward the centre of the lane on the other, so being a few
 * pixels off a gap slides you into it instead of wedging you on the pillar
 * beside it. `alongX` is the axis being corrected, not the one being walked.
 */
function nudge(
  tiles: Tile[],
  bombs: Bomb[],
  seat: Seat,
  x: number,
  y: number,
  alongX: boolean,
  maxStep: number
): [number, number] {
  const v = alongX ? x : y;
  const delta = laneCentre(v) - v;
  if (delta === 0) return [x, y];
  const step = Math.min(Math.abs(delta), maxStep) * (delta < 0 ? -1 : 1);
  const nx = alongX ? x + step : x;
  const ny = alongX ? y : y + step;
  return blocked(tiles, bombs, seat, nx, ny) ? [x, y] : [nx, ny];
}

/* ---- construction ------------------------------------------------------- */

/** Spawn corners stay walkable: nobody may be bricked in before the first move. */
function nearSpawn(cx: number, cy: number): boolean {
  for (const [sx, sy] of SPAWN_CELLS) {
    if (Math.abs(cx - sx) + Math.abs(cy - sy) <= 2) return true;
  }
  return false;
}

function makeBomber(seat: PlayerIndex): Bomber {
  const [cx, cy] = SPAWN_CELLS[seat];
  return {
    x: cx * CELL + CELL / 2,
    y: cy * CELL + CELL / 2,
    // Both start looking across the arena at each other.
    facing: seat === 0 ? 1 : 3,
    lives: MAX_LIVES,
    deaths: 0,
    bombCap: START_BOMBS,
    radius: START_RADIUS,
    boots: 0,
    invuln: INVULN_TICKS,
    respawn: 0,
    dropHeld: false,
  };
}

export function speedOf(b: Bomber): number {
  return BASE_SPEED + b.boots * SPEED_STEP;
}

/** True when a bomber could walk onto this cell: in bounds, empty, no bomb on it. */
export function isOpen(world: BomberWorld, cx: number, cy: number): boolean {
  if (cx < 0 || cy < 0 || cx >= COLS || cy >= ROWS) return false;
  if (world.tiles[cellIndex(cx, cy)] !== EMPTY) return false;
  return !world.bombs.some((b) => b.cx === cx && b.cy === cy);
}

/* ---- the game ----------------------------------------------------------- */

export const bomber: RealtimeGameDef<BomberWorld, BomberInput> = {
  kind: "realtime",
  id: "bomber",
  name: "Fuse",
  tagline: "Blast a path, don't stand in it",
  blurb:
    "Two bombers in one maze. Blow through the soft blocks for longer blasts and more bombs, then trap your opponent in a cross of flame — three lives each, and the walls close in if you stall.",
  estMinutes: 6,

  dt: 1 / 60,
  width: FIELD_W,
  height: FIELD_H,

  createWorld(seed) {
    let rng = (seed | 0) === 0 ? 0x9e3779b9 | 0 : seed | 0;
    const tiles: Tile[] = new Array<Tile>(COLS * ROWS).fill(EMPTY);

    for (let cy = 0; cy < ROWS; cy++) {
      for (let cx = 0; cx < COLS; cx++) {
        const border = cx === 0 || cy === 0 || cx === COLS - 1 || cy === ROWS - 1;
        // The classic lattice: an indestructible pillar on every even/even cell.
        if (border || (cx % 2 === 0 && cy % 2 === 0)) tiles[cellIndex(cx, cy)] = HARD;
      }
    }

    // Soft blocks last, in a fixed scan order so both peers roll the same maze.
    for (let cy = 1; cy < ROWS - 1; cy++) {
      for (let cx = 1; cx < COLS - 1; cx++) {
        if (tiles[cellIndex(cx, cy)] !== EMPTY || nearSpawn(cx, cy)) continue;
        rng = nextRng(rng);
        if (unit(rng) < SOFT_DENSITY) tiles[cellIndex(cx, cy)] = SOFT;
      }
    }

    return {
      tick: 0,
      rng,
      nextBombId: 1,
      tiles,
      bombers: [makeBomber(0), makeBomber(1)],
      bombs: [],
      flames: [],
      powerups: [],
      closing: 0,
      over: false,
      winner: null,
    };
  },

  emptyInput() {
    return { up: false, down: false, left: false, right: false, drop: false };
  },

  step(world, inputs, dt) {
    // A finished match holds its last frame. Returning the same world is pure.
    if (world.over) return world;

    const tick = world.tick + 1;
    let rng = world.rng;
    let nextBombId = world.nextBombId;

    // Containers get copied up front: the guest re-steps from snapshots it must
    // be able to hand back to us unchanged.
    const tiles: Tile[] = world.tiles.slice();
    const powerups: Powerup[] = [...world.powerups];
    let bombs: Bomb[] = world.bombs.map((b) => ({
      ...b,
      pass: [b.pass[0], b.pass[1]] as [boolean, boolean],
    }));
    const bombers: [Bomber, Bomber] = [{ ...world.bombers[0] }, { ...world.bombers[1] }];

    /* -- sudden death: one wall drops along the spiral ---------------------- */

    let closing = world.closing;
    if (tick >= SUDDEN_START && closing < SPIRAL.length && (tick - SUDDEN_START) % SUDDEN_INTERVAL === 0) {
      const cell = SPIRAL[closing];
      closing += 1;
      tiles[cell] = HARD;
      // A wall lands on whatever was there: bombs are smothered, not set off.
      bombs = bombs.filter((b) => cellIndex(b.cx, b.cy) !== cell);
      const p = powerups.findIndex((u) => cellIndex(u.cx, u.cy) === cell);
      if (p >= 0) powerups.splice(p, 1);
    }

    /* -- bombers: timers, movement, drops ----------------------------------- */

    for (let s = 0; s < 2; s++) {
      const seat = (s === 0 ? 0 : 1) as PlayerIndex;
      const me = bombers[seat];
      const input = inputs[seat] ?? NO_INPUT;

      if (me.invuln > 0) me.invuln -= 1;

      if (me.respawn > 0) {
        me.respawn -= 1;
        // Track the button while down, so a held key doesn't drop on return.
        me.dropHeld = input.drop;
        if (me.respawn === 0) {
          if (me.lives > 0) {
            const [sx, sy] = SPAWN_CELLS[seat];
            me.x = sx * CELL + CELL / 2;
            me.y = sy * CELL + CELL / 2;
            me.facing = seat === 0 ? 1 : 3;
            me.invuln = INVULN_TICKS;
            // Anything already sitting on the corner is walked out of, not into.
            for (const b of bombs) {
              if (overlapsCell(me.x, me.y, b.cx, b.cy)) b.pass[seat] = true;
            }
          } else {
            // Out of lives: stay down. `over` lands below, so this never ticks again.
            me.respawn = 1;
          }
        }
        continue;
      }

      let mx = (input.right ? 1 : 0) - (input.left ? 1 : 0);
      let my = (input.down ? 1 : 0) - (input.up ? 1 : 0);
      if (mx !== 0 && my !== 0) {
        // No diagonals on a grid. Keep whichever axis is actually open, so
        // holding two keys into a corner turns instead of stalling.
        if (blocked(tiles, bombs, seat, me.x + mx * (PLAYER_R + 1), me.y)) mx = 0;
        else my = 0;
      }

      if (mx !== 0) me.facing = mx > 0 ? 1 : 3;
      else if (my !== 0) me.facing = my > 0 ? 2 : 0;

      const speed = speedOf(me);
      const dist = speed * dt;
      if (mx !== 0 || my !== 0) {
        // Centre first, then walk — a nudge that lands this tick can unblock
        // the same tick's step, which is what makes the turn feel forgiving.
        // The axis being corrected is the one you are *not* walking down.
        [me.x, me.y] = nudge(tiles, bombs, seat, me.x, me.y, mx === 0, speed * NUDGE_FACTOR * dt);
        [me.x, me.y] = slide(tiles, bombs, seat, me.x, me.y, mx, my, dist);
      }

      // Drop on the rising edge only, on the cell under your feet.
      const wants = input.drop && !me.dropHeld;
      me.dropHeld = input.drop;
      if (wants) {
        const cx = cellOf(me.x);
        const cy = cellOf(me.y);
        const live = bombs.reduce((n, b) => (b.owner === seat ? n + 1 : n), 0);
        const taken = bombs.some((b) => b.cx === cx && b.cy === cy);
        if (live < me.bombCap && !taken && tiles[cellIndex(cx, cy)] === EMPTY) {
          bombs.push({
            id: nextBombId++,
            cx,
            cy,
            owner: seat,
            fuse: FUSE_TICKS,
            radius: me.radius,
            pass: [seat === 0, seat === 1],
          });
        }
      }
    }

    // A bomb turns solid for you the instant you're clear of it.
    for (const b of bombs) {
      for (let s = 0; s < 2; s++) {
        const seat = (s === 0 ? 0 : 1) as PlayerIndex;
        if (!b.pass[seat]) continue;
        const who = bombers[seat];
        if (!overlapsCell(who.x, who.y, b.cx, b.cy)) b.pass[seat] = false;
      }
      b.fuse -= 1;
    }

    /* -- detonation, chained ------------------------------------------------ */

    // Old flames age first; new ones overwrite them on any shared cell.
    const flameMap = new Map<number, Flame>();
    for (const f of world.flames) {
      const life = f.life - 1;
      if (life > 0) flameMap.set(cellIndex(f.cx, f.cy), { ...f, life });
    }

    const spent = new Set<number>();
    const queue: Bomb[] = bombs.filter((b) => b.fuse <= 0);

    while (queue.length > 0) {
      const b = queue.shift() as Bomb;
      if (spent.has(b.id)) continue;
      spent.add(b.id);
      flameMap.set(cellIndex(b.cx, b.cy), { cx: b.cx, cy: b.cy, life: FLAME_TICKS, axis: 0 });

      for (const [dx, dy] of DIRS) {
        for (let r = 1; r <= b.radius; r++) {
          const cx = b.cx + dx * r;
          const cy = b.cy + dy * r;
          if (cx < 0 || cy < 0 || cx >= COLS || cy >= ROWS) break;
          const cell = cellIndex(cx, cy);
          const tile = tiles[cell];
          if (tile === HARD) break;

          const axis: 0 | 1 | 2 = dx !== 0 ? 1 : 2;
          flameMap.set(cell, { cx, cy, life: FLAME_TICKS, axis });

          if (tile === SOFT) {
            // The first soft block in each arm goes, and the arm stops there.
            tiles[cell] = EMPTY;
            rng = nextRng(rng);
            if (unit(rng) < POWERUP_CHANCE) {
              rng = nextRng(rng);
              const roll = unit(rng);
              const kind: PowerKind = roll < 0.4 ? "bomb" : roll < 0.78 ? "fire" : "speed";
              powerups.push({ cx, cy, kind });
            }
            break;
          }

          // A loose pickup burns; the arm carries on past the ashes.
          const p = powerups.findIndex((u) => u.cx === cx && u.cy === cy);
          if (p >= 0) powerups.splice(p, 1);

          const hit = bombs.find((o) => o.cx === cx && o.cy === cy && !spent.has(o.id));
          if (hit) {
            queue.push(hit);
            break;
          }
        }
      }
    }

    if (spent.size > 0) bombs = bombs.filter((b) => !spent.has(b.id));
    const flames: Flame[] = [...flameMap.values()];

    /* -- pickups, then deaths ----------------------------------------------- */

    for (let s = 0; s < 2; s++) {
      const seat = (s === 0 ? 0 : 1) as PlayerIndex;
      const me = bombers[seat];
      if (me.respawn > 0 || me.lives <= 0) continue;

      const cx = cellOf(me.x);
      const cy = cellOf(me.y);

      const p = powerups.findIndex((u) => u.cx === cx && u.cy === cy);
      if (p >= 0) {
        const kind = powerups[p].kind;
        powerups.splice(p, 1);
        if (kind === "bomb") me.bombCap = Math.min(me.bombCap + 1, MAX_BOMBS);
        else if (kind === "fire") me.radius = Math.min(me.radius + 1, MAX_RADIUS);
        else me.boots = Math.min(me.boots + 1, MAX_BOOTS);
      }

      // Spawn protection stops flames. It does not stop a wall landing on you —
      // otherwise sudden death could be sat out.
      const crushed = tiles[cellIndex(cx, cy)] === HARD;
      const burned = me.invuln === 0 && flameMap.has(cellIndex(cx, cy));
      if (crushed || burned) {
        me.lives -= 1;
        me.deaths += 1;
        me.respawn = RESPAWN_TICKS;
      }
    }

    const out0 = bombers[0].lives <= 0;
    const out1 = bombers[1].lives <= 0;
    const over = out0 || out1;
    const winner: PlayerIndex | null = !over ? null : out0 && out1 ? null : out0 ? 1 : 0;

    return {
      tick,
      rng,
      nextBombId,
      tiles,
      bombers,
      bombs,
      flames,
      powerups,
      closing,
      over,
      winner,
    };
  },

  result(world): GameResult {
    return world.over ? { over: true, winner: world.winner } : { over: false };
  },

  /**
   * The guest walks their own bomber, so snapping it to a snapshot twenty times
   * a second makes it judder against the keys. The grid, the bombs, the flames
   * and the powerups are all the host's call — only the viewer's own position
   * and facing come from the local prediction, and only while the two agree
   * about which life we're on.
   */
  reconcile(predicted, authoritative, viewer) {
    const auth = authoritative.bombers[viewer];
    const pred = predicted.bombers[viewer];

    const diverged =
      auth.respawn > 0 ||
      pred.respawn > 0 ||
      auth.lives !== pred.lives ||
      auth.deaths !== pred.deaths ||
      Math.abs(auth.x - pred.x) > CELL * 2 ||
      Math.abs(auth.y - pred.y) > CELL * 2;
    if (diverged) return authoritative;

    const bombers: [Bomber, Bomber] = [authoritative.bombers[0], authoritative.bombers[1]];
    bombers[viewer] = {
      ...auth,
      x: pred.x,
      y: pred.y,
      facing: pred.facing,
      dropHeld: pred.dropHeld,
    };
    return { ...authoritative, bombers };
  },

  statusFor(world, viewer) {
    if (world.over) {
      if (world.winner === null) return "Caught in the same blast — a draw.";
      return world.winner === viewer ? "The maze is yours." : "You're out of lives.";
    }
    const me = world.bombers[viewer];
    if (me.respawn > 0) return `Back in ${Math.ceil(me.respawn / 60)}…`;
    if (world.closing > 0) return "Sudden death — the walls are coming in.";
    const them = world.bombers[viewer === 0 ? 1 : 0];
    return `${me.lives} ${me.lives === 1 ? "life" : "lives"} left · opponent has ${them.lives}`;
  },
};
