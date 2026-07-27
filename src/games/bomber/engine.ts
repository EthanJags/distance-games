import type { GameResult, PlayerIndex, RealtimeGameDef, Seat } from "@/games/types";

/* ------------------------------------------------------------------ *
 * Fuse — Bomberman for two, three or four.
 *
 * Everything here is pure: no Math.random, no clock, no module state
 * that changes. Every peer runs `step` sixty times a second on their own
 * machine, so a single stray random or a shared counter shows up as the
 * screens quietly disagreeing about who is still alive.
 *
 * Two things need care that pong doesn't have: the tile grid and the
 * bomb list are containers, so every tick copies them rather than
 * writing into the world it was handed. Bomb ids come from a counter in
 * the world. Chance — soft-block layout, what drops out of one — pulls
 * from the world's xorshift.
 *
 * Seat count lives in the world, as `bombers.length`. Nothing here
 * assumes two: a bomb's pass list is as long as the field has bombers,
 * and the match ends when one is left standing — or nobody is, which a
 * four-way chain detonation makes a real outcome rather than a curio.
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

/**
 * One corner each, taken in diagonal pairs: the first two are the top-left and
 * bottom-right of the old duel, so a two-player game is laid out exactly as it
 * always was, and seats 2 and 3 fill the other diagonal. Adding a third player
 * never moves the first two.
 */
export const SPAWN_CELLS: readonly [number, number][] = [
  [1, 1],
  [COLS - 2, ROWS - 2],
  [COLS - 2, 1],
  [1, ROWS - 2],
];

/** As many bombers as there are corners. */
export const MAX_SEATS = SPAWN_CELLS.length;

/** Each corner opens looking down the long axis, across the arena. */
const SPAWN_FACING: readonly (0 | 1 | 2 | 3)[] = [1, 3, 3, 1];

/** Clamps whatever the room asked for to a seat count this arena can hold. */
function seatCount(playerCount: number): number {
  const n = Math.floor(playerCount);
  if (!Number.isFinite(n) || n < 2) return 2;
  return n > MAX_SEATS ? MAX_SEATS : n;
}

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
   * Seats currently allowed to walk through it, one flag per seat in the match.
   * Set for the owner at drop — you're standing on the thing — and cleared the
   * moment they step off.
   */
  pass: boolean[];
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
  /** One per seat, indexed by seat. Its length is the match's seat count. */
  bombers: Bomber[];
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

/**
 * Spawn corners stay walkable: nobody may be bricked in before the first move.
 * Only the corners actually in play are cleared, so a two-player maze is rolled
 * exactly as it was before the other two corners existed.
 */
function nearSpawn(cx: number, cy: number, seats: number): boolean {
  for (let s = 0; s < seats; s++) {
    const [sx, sy] = SPAWN_CELLS[s];
    if (Math.abs(cx - sx) + Math.abs(cy - sy) <= 2) return true;
  }
  return false;
}

function makeBomber(seat: PlayerIndex): Bomber {
  const [cx, cy] = SPAWN_CELLS[seat];
  return {
    x: cx * CELL + CELL / 2,
    y: cy * CELL + CELL / 2,
    facing: SPAWN_FACING[seat],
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

/* ---- bot ---------------------------------------------------------------- */

/** What a cell carries when nothing at all is due to burn it. */
const BOT_CLEAR = 9999;
/** Ticks of daylight the bot wants before it will set foot on a cell. */
const BOT_MARGIN = 30;
/** How far the searches look. The arena's longest corridor walk, near enough. */
const BOT_DEPTH = 24;

/** Does this bomb's cross reach that cell? Arms stop at hard, and on soft. */
function botReaches(tiles: Tile[], b: Bomb, cx: number, cy: number): boolean {
  if (b.cx === cx && b.cy === cy) return true;
  if (b.cx !== cx && b.cy !== cy) return false;
  const n = Math.abs(cx - b.cx) + Math.abs(cy - b.cy);
  if (n > b.radius) return false;
  const dx = Math.sign(cx - b.cx);
  const dy = Math.sign(cy - b.cy);
  for (let r = 1; r <= n; r++) {
    const tile = tiles[cellIndex(b.cx + dx * r, b.cy + dy * r)];
    if (tile === HARD) return false;
    if (tile === SOFT) return r === n;
  }
  return true;
}

/**
 * Ticks until each cell catches fire, `BOT_CLEAR` where nothing is coming.
 *
 * This map is the whole of the bot's self-preservation, and the bomb it just
 * dropped is in it exactly like anyone else's — which is what stops the one
 * mistake that matters here, dropping a bomb and standing next to it.
 */
function botDanger(world: BomberWorld, extra: Bomb | null): Int16Array {
  const danger = new Int16Array(COLS * ROWS).fill(BOT_CLEAR);
  const bombs = extra ? [...world.bombs, extra] : world.bombs;
  const fuses = bombs.map((b) => b.fuse);

  // A cross that reaches another bomb sets it off early. Relaxing twice
  // settles any chain this arena holds in practice.
  for (let pass = 0; pass < 2; pass++) {
    let changed = false;
    for (let i = 0; i < bombs.length; i++) {
      for (let j = 0; j < bombs.length; j++) {
        if (i === j || fuses[i] >= fuses[j]) continue;
        if (!botReaches(world.tiles, bombs[i], bombs[j].cx, bombs[j].cy)) continue;
        fuses[j] = fuses[i];
        changed = true;
      }
    }
    if (!changed) break;
  }

  for (let i = 0; i < bombs.length; i++) {
    const b = bombs[i];
    const t = fuses[i];
    const centre = cellIndex(b.cx, b.cy);
    if (t < danger[centre]) danger[centre] = t;
    for (const [dx, dy] of DIRS) {
      for (let r = 1; r <= b.radius; r++) {
        const cx = b.cx + dx * r;
        const cy = b.cy + dy * r;
        if (cx < 0 || cy < 0 || cx >= COLS || cy >= ROWS) break;
        const cell = cellIndex(cx, cy);
        const tile = world.tiles[cell];
        if (tile === HARD) break;
        if (t < danger[cell]) danger[cell] = t;
        if (tile === SOFT) break;
      }
    }
  }

  // Burning now.
  for (const f of world.flames) danger[cellIndex(f.cx, f.cy)] = 0;

  // Sudden death drops walls down a fixed spiral, and a wall lands on you
  // whatever you are standing on — so the next few cells are danger too.
  if (world.tick >= SUDDEN_START - 120) {
    const end = Math.min(world.closing + 4, SPIRAL.length);
    for (let i = world.closing; i < end; i++) {
      const due = Math.max(0, SUDDEN_START + i * SUDDEN_INTERVAL - world.tick);
      const cell = SPIRAL[i];
      if (due < danger[cell]) danger[cell] = due;
    }
  }

  return danger;
}

/**
 * Breadth-first over walkable cells, for the best cell `rank` scores above
 * zero. Returns which way to step out of the start cell.
 *
 * Two things it is careful about. A cell that will be burning by the time the
 * walk arrives is not walked through — the timing is the point here, not the
 * geometry. And it takes the best goal rather than the first: stopping at the
 * nearest one means a bomber in a fresh maze spends the whole match opening
 * blocks under its own feet and never goes looking for anybody.
 */
function botWalk(
  world: BomberWorld,
  danger: Int16Array,
  bombAt: Uint8Array,
  start: number,
  ticksPerCell: number,
  rank: (cell: number, dist: number) => number
): number {
  const size = COLS * ROWS;
  const from = new Int16Array(size).fill(-1);
  const dist = new Int16Array(size).fill(-1);
  const queue = new Int16Array(size);
  let head = 0;
  let tail = 0;
  queue[tail++] = start;
  dist[start] = 0;
  let goal = -1;
  let best = 0;

  while (head < tail) {
    const cell = queue[head++];
    const d = dist[cell];
    // Nearest first, so a later cell has to be strictly better to displace one.
    if (d > 0) {
      const score = rank(cell, d);
      if (score > best) {
        best = score;
        goal = cell;
      }
    }
    if (d >= BOT_DEPTH) continue;
    const cx = cell % COLS;
    const cy = (cell - cx) / COLS;
    for (let i = 0; i < 4; i++) {
      const nx = cx + DIRS[i][0];
      const ny = cy + DIRS[i][1];
      if (nx < 0 || ny < 0 || nx >= COLS || ny >= ROWS) continue;
      const nc = cellIndex(nx, ny);
      if (dist[nc] >= 0) continue;
      if (world.tiles[nc] !== EMPTY || bombAt[nc] === 1) continue;
      // The walk is costed at a third over the book rate: cornering, the lane
      // nudge and a rival in the doorway all make a cell take longer than the
      // arithmetic says, and every one of those overruns is a death.
      if (danger[nc] <= (d + 1) * ticksPerCell * 1.35 + BOT_MARGIN) continue;
      dist[nc] = d + 1;
      from[nc] = cell;
      queue[tail++] = nc;
    }
  }

  if (goal < 0) return -1;
  // Back down the chain to the step that leaves the start cell.
  let c = goal;
  while (from[c] !== start) c = from[c];
  const dx = (c % COLS) - (start % COLS);
  return dx === 1 ? 1 : dx === -1 ? 3 : c > start ? 2 : 0;
}

/* ---- the game ----------------------------------------------------------- */

export const bomber: RealtimeGameDef<BomberWorld, BomberInput> = {
  kind: "realtime",
  id: "bomber",
  name: "Fuse",
  tagline: "Blast a path, don't stand in it",
  blurb:
    "Two to four bombers in one maze. Blow through the soft blocks for longer blasts and more bombs, then trap the others in a cross of flame — three lives each, and the walls close in if you stall.",
  estMinutes: 6,
  seats: [2, 3, 4],

  dt: 1 / 60,
  width: FIELD_W,
  height: FIELD_H,

  createWorld(seed, playerCount) {
    const seats = seatCount(playerCount);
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
        if (tiles[cellIndex(cx, cy)] !== EMPTY || nearSpawn(cx, cy, seats)) continue;
        rng = nextRng(rng);
        if (unit(rng) < SOFT_DENSITY) tiles[cellIndex(cx, cy)] = SOFT;
      }
    }

    return {
      tick: 0,
      rng,
      nextBombId: 1,
      tiles,
      bombers: Array.from({ length: seats }, (_, s) => makeBomber(s)),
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
    const seats = world.bombers.length;
    let rng = world.rng;
    let nextBombId = world.nextBombId;

    // Containers get copied up front: the guest re-steps from snapshots it must
    // be able to hand back to us unchanged. `pass` is a container too, one flag
    // per seat, so it is sliced rather than shared.
    const tiles: Tile[] = world.tiles.slice();
    const powerups: Powerup[] = [...world.powerups];
    let bombs: Bomb[] = world.bombs.map((b) => ({ ...b, pass: b.pass.slice() }));
    const bombers: Bomber[] = world.bombers.map((b) => ({ ...b }));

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

    for (let seat = 0; seat < seats; seat++) {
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
            me.facing = SPAWN_FACING[seat];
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
            // Only the seat standing on it may walk off it.
            pass: bombers.map((_, i) => i === seat),
          });
        }
      }
    }

    // A bomb turns solid for you the instant you're clear of it.
    for (const b of bombs) {
      for (let seat = 0; seat < seats; seat++) {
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

    for (let seat = 0; seat < seats; seat++) {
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

    // Every seat's death is resolved above before anyone is counted out, so a
    // chain that takes the last two bombers on one tick leaves nobody standing
    // — with four players and bombs setting each other off, that is a real
    // outcome and not a curiosity. Nobody standing is a draw.
    let survivors = 0;
    let lastStanding: PlayerIndex | null = null;
    for (let seat = 0; seat < seats; seat++) {
      if (bombers[seat].lives <= 0) continue;
      survivors += 1;
      lastStanding = seat;
    }
    const over = survivors <= 1;
    const winner: PlayerIndex | null = survivors === 1 ? lastStanding : null;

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

  /**
   * A digger that knows where its own blast goes.
   *
   * Every tick it builds a map of when each cell will be on fire, and every
   * decision reads it: it will not step onto a cell that burns before it can
   * be out the other side, and it will not drop a bomb at all unless a cell it
   * can still reach afterwards is clear of the cross. Retreating is not a rule
   * bolted on — the bomb it just dropped is in the same map as everyone
   * else's, so the tick after the drop it is already running.
   *
   * Where a human beats it: it only threatens someone already lined up in a
   * row or a column with it, so it never cuts you off and never bombs where
   * you are *going*. It also prefers opening blocks to hunting, which leaves
   * it out in the open on a fresh maze, and it retreats to the nearest safe
   * cell rather than the best one — a second bomb on that cell traps it.
   */
  bot(world, seat) {
    const me = world.bombers[seat];
    const input: BomberInput = { up: false, down: false, left: false, right: false, drop: false };
    if (world.over || !me || me.lives <= 0 || me.respawn > 0) return input;

    const cx = cellOf(me.x);
    const cy = cellOf(me.y);
    const here = cellIndex(cx, cy);
    const danger = botDanger(world, null);
    // Cells per tick, from this bomber's own boots. Six cells is a full fuse.
    const ticksPerCell = (CELL * 60) / speedOf(me);

    const bombAt = new Uint8Array(COLS * ROWS);
    for (const b of world.bombs) bombAt[cellIndex(b.cx, b.cy)] = 1;

    // The nearest rival, as the crow flies. Both the digging and the retreat
    // are aimed at it: a bomber that always takes the nearest block and the
    // nearest bolt-hole works a hole around its own corner all match and never
    // meets anybody.
    let markX = -1;
    let markY = -1;
    let markD = Infinity;
    for (let j = 0; j < world.bombers.length; j++) {
      if (j === seat) continue;
      const other = world.bombers[j];
      if (other.lives <= 0 || other.respawn > 0) continue;
      const ox = cellOf(other.x);
      const oy = cellOf(other.y);
      const d = Math.abs(ox - cx) + Math.abs(oy - cy);
      if (d >= markD) continue;
      markD = d;
      markX = ox;
      markY = oy;
    }
    /** Ground worth being on, on a scale that keeps ties in walking order. */
    const toward = (c: number, r: number): number =>
      markX < 0 ? 1 : 1 + Math.max(0, 24 - Math.abs(markX - c) - Math.abs(markY - r)) / 30;

    let dir = -1;
    // Standing anywhere a blast will reach is standing in it: a fuse is 2.4
    // seconds and a cell takes most of half of one to cross, so "leave when it
    // is about to go off" is "leave too late". The bomb it dropped last tick
    // is what puts it here, and this is the line that makes it run.
    const cornered = danger[here] < BOT_CLEAR;
    if (cornered) {
      // Ground the cross cannot reach, nearest first but leaning toward the
      // mark — a retreat that always goes backwards gives away every yard the
      // last bomb bought.
      dir = botWalk(world, danger, bombAt, here, ticksPerCell, (cell) =>
        danger[cell] === BOT_CLEAR ? toward(cell % COLS, (cell - (cell % COLS)) / COLS) : 0
      );
      if (dir < 0) {
        // Walled in with no clear cell in reach: take the one that burns last.
        let latest = danger[here];
        for (let i = 0; i < 4; i++) {
          const nx = cx + DIRS[i][0];
          const ny = cy + DIRS[i][1];
          if (nx < 0 || ny < 0 || nx >= COLS || ny >= ROWS) continue;
          const nc = cellIndex(nx, ny);
          if (world.tiles[nc] !== EMPTY || bombAt[nc] === 1) continue;
          if (danger[nc] <= latest) continue;
          latest = danger[nc];
          dir = i;
        }
      }
    } else {
      // Drop when it opens something or threatens someone — and only when the
      // ground it needs afterwards actually exists.
      const live = world.bombs.reduce((n, b) => (b.owner === seat ? n + 1 : n), 0);
      if (!me.dropHeld && live < me.bombCap && world.tiles[here] === EMPTY && bombAt[here] === 0) {
        const hypo: Bomb = {
          id: -1,
          cx,
          cy,
          owner: seat,
          fuse: FUSE_TICKS,
          radius: me.radius,
          pass: [],
        };
        let worth = false;
        for (const [dx, dy] of DIRS) {
          const nx = cx + dx;
          const ny = cy + dy;
          if (nx < 0 || ny < 0 || nx >= COLS || ny >= ROWS) continue;
          if (world.tiles[cellIndex(nx, ny)] === SOFT) worth = true;
        }
        if (!worth) {
          for (let j = 0; j < world.bombers.length; j++) {
            if (j === seat) continue;
            const other = world.bombers[j];
            if (other.lives <= 0 || other.respawn > 0 || other.invuln > 0) continue;
            if (botReaches(world.tiles, hypo, cellOf(other.x), cellOf(other.y))) worth = true;
          }
        }
        if (worth) {
          const after = botDanger(world, hypo);
          input.drop =
            botWalk(world, after, bombAt, here, ticksPerCell, (cell) =>
              after[cell] === BOT_CLEAR ? 1 : 0
            ) >= 0;
        }
      }

      // Dropping lands on the cell underfoot, so it stands still for the one
      // tick that takes rather than laying the bomb somewhere it didn't plan.
      if (!input.drop) {
        dir = botWalk(world, danger, bombAt, here, ticksPerCell, (cell) => {
          // Somewhere a blast will reach is not somewhere to be going, however
          // good the reason: walking through one is a risk it takes, standing
          // in one is the mistake this whole bot exists not to make.
          if (danger[cell] !== BOT_CLEAR) return 0;
          const c = cell % COLS;
          const r = (cell - c) / COLS;
          // A rival is worth crossing the arena for; a pickup is worth a
          // detour; a soft block is only worth taking if it is on the way.
          for (let j = 0; j < world.bombers.length; j++) {
            if (j === seat) continue;
            const other = world.bombers[j];
            if (other.lives <= 0 || other.respawn > 0) continue;
            if (cellOf(other.x) === c && cellOf(other.y) === r) return 3;
          }
          for (const u of world.powerups) if (u.cx === c && u.cy === r) return 2;
          for (const [dx, dy] of DIRS) {
            const nx = c + dx;
            const ny = r + dy;
            if (nx < 0 || ny < 0 || nx >= COLS || ny >= ROWS) continue;
            if (world.tiles[cellIndex(nx, ny)] !== SOFT) continue;
            // Between two blocks worth opening, the one nearer the mark wins.
            return toward(c, r);
          }
          return 0;
        });
      }
    }

    if (dir === 0) input.up = true;
    else if (dir === 1) input.right = true;
    else if (dir === 2) input.down = true;
    else if (dir === 3) input.left = true;
    return input;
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
    // A snapshot from a match with a different seat count is not ours to blend.
    if (!auth || !pred) return authoritative;

    const diverged =
      auth.respawn > 0 ||
      pred.respawn > 0 ||
      auth.lives !== pred.lives ||
      auth.deaths !== pred.deaths ||
      Math.abs(auth.x - pred.x) > CELL * 2 ||
      Math.abs(auth.y - pred.y) > CELL * 2;
    if (diverged) return authoritative;

    const bombers: Bomber[] = authoritative.bombers.slice();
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
      if (world.winner === null) {
        return world.bombers.length === 2
          ? "Caught in the same blast — a draw."
          : "Nobody walked out of that one — a draw.";
      }
      return world.winner === viewer ? "The maze is yours." : "You're out of lives.";
    }
    const me = world.bombers[viewer];
    if (!me) return null;
    if (me.respawn > 0) return `Back in ${Math.ceil(me.respawn / 60)}…`;
    if (world.closing > 0) return "Sudden death — the walls are coming in.";
    const lives = `${me.lives} ${me.lives === 1 ? "life" : "lives"} left`;
    if (world.bombers.length === 2) {
      return `${lives} · opponent has ${world.bombers[viewer === 0 ? 1 : 0].lives}`;
    }
    // Past a duel the interesting number is how many are still in it, not each
    // rival's tally — that lives in the HUD, which has room for it.
    const rivals = world.bombers.reduce(
      (n, b, s) => (s !== viewer && b.lives > 0 ? n + 1 : n),
      0
    );
    return `${lives} · ${rivals} ${rivals === 1 ? "rival" : "rivals"} still standing`;
  },
};
