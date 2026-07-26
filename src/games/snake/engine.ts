import type { GameResult, RealtimeGameDef, Seat } from "@/games/types";

/* ------------------------------------------------------------------ *
 * Snake Duel — two snakes, one grid.
 *
 * The simulation is a lockstep grid: `dt` never moves anything. Snakes
 * advance one cell every `stepEvery` ticks, and every timer in here is
 * an integer tick counter, so both peers agree on the exact tick a
 * snake turns, eats or dies. Wall-clock would put them in different
 * cells within a minute.
 *
 * Everything is pure — no Math.random, no Date.now, no module state.
 * Pellets come from an xorshift threaded through the world, so both
 * peers roll the same cell on the same tick. Bodies are arrays, which
 * makes mutation easy to do by accident: every write here builds a new
 * array rather than pushing into the one it was handed.
 * ------------------------------------------------------------------ */

/* ---- field --------------------------------------------------------------- */

export const COLS = 29;
export const ROWS = 19;
export const CELL = 30;

/** Band above the board carrying the score. Part of the logical field. */
export const HUD_H = 60;
export const BOARD_W = COLS * CELL;
export const BOARD_H = ROWS * CELL;
/** Board origin — x is 0, y sits below the HUD band. */
export const BOARD_Y = HUD_H;

export const FIELD_W = BOARD_W;
export const FIELD_H = HUD_H + BOARD_H;

/* ---- match --------------------------------------------------------------- */

export const WIN_ROUNDS = 3;
/** A round of nothing but head-on draws scores nobody, so the match needs a floor. */
export const MAX_ROUNDS = 9;
/** 60s. On expiry the longer snake takes the round — a stalemate can't run forever. */
export const ROUND_TICKS = 60 * 60;
/** 1.5s of frozen board between rounds, so you can see what killed you. */
export const INTERMISSION_TICKS = 90;

/* ---- pace ---------------------------------------------------------------- */

/** Ticks per cell at the start of a round: ~8.5 cells/sec. */
const STEP_START = 7;
/** The floor, ~15 cells/sec. Fast enough that a long snake is genuinely in the way. */
const STEP_MIN = 4;
/** One tick comes off the cadence every ten seconds of round time. */
const SPEEDUP_EVERY = 600;

export const START_LEN = 4;
const PELLET_COUNT = 2;
/** Segments a pellet is worth, paid out one per grid step. */
const PELLET_GROW = 3;
/** Buffered turns. Two is enough for a deliberate double-tap round a corner. */
const QUEUE_MAX = 2;

/* ---- types --------------------------------------------------------------- */

/** 0 right, 1 down, 2 left, 3 up. Indexes `DIRS`. */
export type Dir = 0 | 1 | 2 | 3;

export const DIRS: readonly { x: number; y: number }[] = [
  { x: 1, y: 0 },
  { x: 0, y: 1 },
  { x: -1, y: 0 },
  { x: 0, y: -1 },
];

export type Cell = { x: number; y: number };

export type Snake = {
  /** Head first, tail last. Grid cells. */
  body: Cell[];
  /** The direction the head is travelling right now. */
  dir: Dir;
  /** Turns waiting for a grid step, oldest first. At most `QUEUE_MAX`. */
  queue: Dir[];
  /** Segments still owed by pellets eaten, paid one per step. */
  grow: number;
  alive: boolean;
};

/**
 * The player publishes the direction they last asked for, not a keypress. The
 * engine only queues it when it differs from where the snake is already headed,
 * which makes a stale input idempotent — the stage can republish it forever.
 *
 * `round` is what stops that stickiness leaking across a round boundary: a
 * fresh snake spawns facing a fixed direction, and without the stamp the last
 * direction of the previous round would read as a turn on the opening tick.
 */
export type SnakeInput = { dir: Dir | null; round: number };

export type SnakeWorld = {
  tick: number;
  /** xorshift32 state. Never zero. */
  rng: number;
  snakes: [Snake, Snake];
  pellets: Cell[];
  /** Ticks until the next grid step. Counts down to zero, then the snakes move. */
  stepIn: number;
  /** Ticks between grid steps right now. Shrinks as the round goes on. */
  stepEvery: number;
  /** Ticks elapsed in this round — drives both the speed ramp and the timeout. */
  roundTick: number;
  /** Rounds won, indexed by seat. */
  scores: [number, number];
  /** 1-based; the first round is round one. */
  round: number;
  /** Ticks left of the frozen board between rounds. 0 while a round is live. */
  intermission: number;
  /** Who took the round just ended, for the intermission card. Null is a draw. */
  lastRoundWinner: Seat | null;
  over: boolean;
  winner: Seat | null;
};

/* ---- prng ---------------------------------------------------------------- */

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

/* ---- grid ---------------------------------------------------------------- */

/** Cells are addressed by a single integer so occupancy is a Set lookup. */
function key(x: number, y: number): number {
  return y * COLS + x;
}

function opposite(d: Dir): Dir {
  return ((d + 2) % 4) as Dir;
}

function inBounds(c: Cell): boolean {
  return c.x >= 0 && c.y >= 0 && c.x < COLS && c.y < ROWS;
}

const SPAWNS: readonly { x: number; y: number; dir: Dir }[] = [
  // Opposite sides, running away from each other, mirrored through the centre
  // so neither seat has the better half of the board.
  { x: 5, y: 12, dir: 3 },
  { x: COLS - 6, y: ROWS - 13, dir: 1 },
];

function makeSnake(seat: Seat): Snake {
  const spawn = SPAWNS[seat];
  const step = DIRS[spawn.dir];
  const body: Cell[] = [];
  // The tail trails behind the head, so a snake never starts inside itself.
  for (let i = 0; i < START_LEN; i++) {
    body.push({ x: spawn.x - step.x * i, y: spawn.y - step.y * i });
  }
  return { body, dir: spawn.dir, queue: [], grow: 0, alive: true };
}

/**
 * Picks a free cell for a pellet. Enumerating the free cells rather than
 * rejection-sampling keeps the number of PRNG draws fixed — one — so the two
 * peers can't fall out of step over how many rolls a crowded board took.
 */
function pickFree(
  snakes: readonly Snake[],
  pellets: readonly Cell[],
  seed: number
): { cell: Cell; rng: number } | null {
  const taken = new Set<number>();
  for (const s of snakes) for (const c of s.body) taken.add(key(c.x, c.y));
  for (const p of pellets) taken.add(key(p.x, p.y));

  const free: number[] = [];
  for (let i = 0; i < COLS * ROWS; i++) if (!taken.has(i)) free.push(i);
  if (free.length === 0) return null;

  const rng = nextRng(seed);
  const k = free[Math.floor(unit(rng) * free.length)];
  return { cell: { x: k % COLS, y: Math.floor(k / COLS) }, rng };
}

function stepEveryFor(roundTick: number): number {
  return Math.max(STEP_MIN, STEP_START - Math.floor(roundTick / SPEEDUP_EVERY));
}

/* ---- turns --------------------------------------------------------------- */

/** The direction the next queued turn would leave the snake facing. */
function pendingDir(s: Snake): Dir {
  return s.queue.length > 0 ? s.queue[s.queue.length - 1] : s.dir;
}

/**
 * Queues a requested turn. Reversing into your own neck is refused here rather
 * than at the step, so the queue only ever holds legal turns — and a request
 * that matches where the snake is already going is dropped, which is what lets
 * the stage keep republishing the same direction between presses.
 */
function enqueue(s: Snake, input: SnakeInput | undefined, round: number): Snake {
  if (input?.round !== round) return s;
  const dir = input.dir;
  if (dir === null || dir === undefined) return s;
  if (dir !== 0 && dir !== 1 && dir !== 2 && dir !== 3) return s;
  if (s.queue.length >= QUEUE_MAX) return s;
  const from = pendingDir(s);
  if (dir === from || dir === opposite(from)) return s;
  return { ...s, queue: [...s.queue, dir] };
}

/** Consumes one buffered turn. Called once per grid step, never per tick. */
function applyTurn(s: Snake): Snake {
  if (s.queue.length === 0) return s;
  const dir = s.queue[0];
  const queue = s.queue.slice(1);
  return { ...s, dir: dir === opposite(s.dir) ? s.dir : dir, queue };
}

/* ---- rounds -------------------------------------------------------------- */

/** A fresh board. Scores, the match clock and the PRNG carry over. */
function startRound(world: SnakeWorld): SnakeWorld {
  const snakes: [Snake, Snake] = [makeSnake(0), makeSnake(1)];

  let rng = world.rng;
  let pellets: Cell[] = [];
  while (pellets.length < PELLET_COUNT) {
    const spot = pickFree(snakes, pellets, rng);
    if (spot === null) break;
    rng = spot.rng;
    pellets = [...pellets, spot.cell];
  }

  return {
    ...world,
    rng,
    snakes,
    pellets,
    stepIn: STEP_START,
    stepEvery: STEP_START,
    roundTick: 0,
    round: world.round + 1,
    intermission: 0,
    lastRoundWinner: null,
  };
}

/**
 * Books a round result. A draw scores nobody, so `MAX_ROUNDS` is the backstop
 * that stops two suicidal players playing forever.
 */
function endRound(world: SnakeWorld, winner: Seat | null): SnakeWorld {
  const scores: [number, number] = [world.scores[0], world.scores[1]];
  if (winner !== null) scores[winner] += 1;

  const matchWinner: Seat | null =
    scores[0] >= WIN_ROUNDS ? 0 : scores[1] >= WIN_ROUNDS ? 1 : null;
  const exhausted = world.round >= MAX_ROUNDS;
  const over = matchWinner !== null || exhausted;

  return {
    ...world,
    scores,
    lastRoundWinner: winner,
    intermission: over ? 0 : INTERMISSION_TICKS,
    over,
    winner: over
      ? (matchWinner ?? (scores[0] === scores[1] ? null : scores[0] > scores[1] ? 0 : 1))
      : null,
  };
}

/* ---- the game ------------------------------------------------------------ */

export const snake: RealtimeGameDef<SnakeWorld, SnakeInput> = {
  kind: "realtime",
  id: "snake",
  name: "Snake Duel",
  tagline: "Two snakes, one grid",
  blurb:
    "Steer your snake with the arrow keys, eat the yellow pellets and grow. Hit a wall or any body — yours or theirs — and the round is your opponent's. First to three rounds takes the match.",
  estMinutes: 6,

  dt: 1 / 60,
  width: FIELD_W,
  height: FIELD_H,

  createWorld(seed) {
    const base: SnakeWorld = {
      tick: 0,
      rng: (seed | 0) === 0 ? 0x9e3779b9 | 0 : seed | 0,
      snakes: [makeSnake(0), makeSnake(1)],
      pellets: [],
      stepIn: STEP_START,
      stepEvery: STEP_START,
      roundTick: 0,
      scores: [0, 0],
      round: 0,
      intermission: 0,
      lastRoundWinner: null,
      over: false,
      winner: null,
    };
    return startRound(base);
  },

  emptyInput() {
    return { dir: null, round: 0 };
  },

  // `dt` is deliberately unused: this is a grid game, and everything it counts
  // — the step cadence, the intermission, the round clock — is counted in ticks.
  step(world, inputs) {
    // A finished match holds its last frame. Returning the same world is pure.
    if (world.over) return world;

    // Between rounds the board is frozen; the only thing moving is the clock.
    if (world.intermission > 0) {
      const intermission = world.intermission - 1;
      const next: SnakeWorld = { ...world, tick: world.tick + 1, intermission };
      return intermission === 0 ? startRound(next) : next;
    }

    // Turns are taken every tick, not only on a grid step, so a press made
    // between two steps is buffered rather than dropped.
    const queued: [Snake, Snake] = [
      enqueue(world.snakes[0], inputs[0], world.round),
      enqueue(world.snakes[1], inputs[1], world.round),
    ];

    const roundTick = world.roundTick + 1;
    const stepEvery = stepEveryFor(roundTick);
    // Clamping matters on the tick the cadence quickens: the pending countdown
    // may be longer than the new interval.
    const stepIn = Math.min(world.stepIn, stepEvery) - 1;

    if (stepIn > 0) {
      return { ...world, tick: world.tick + 1, snakes: queued, roundTick, stepEvery, stepIn };
    }

    /* --- one grid step --- */

    const turned: [Snake, Snake] = [applyTurn(queued[0]), applyTurn(queued[1])];
    const heads: [Cell, Cell] = [
      { x: turned[0].body[0].x + DIRS[turned[0].dir].x, y: turned[0].body[0].y + DIRS[turned[0].dir].y },
      { x: turned[1].body[0].x + DIRS[turned[1].dir].x, y: turned[1].body[0].y + DIRS[turned[1].dir].y },
    ];

    const eaten: [number, number] = [
      world.pellets.findIndex((p) => p.x === heads[0].x && p.y === heads[0].y),
      world.pellets.findIndex((p) => p.x === heads[1].x && p.y === heads[1].y),
    ];
    const owed: [number, number] = [
      turned[0].grow + (eaten[0] >= 0 ? PELLET_GROW : 0),
      turned[1].grow + (eaten[1] >= 0 ? PELLET_GROW : 0),
    ];
    const keepTail: [boolean, boolean] = [owed[0] > 0, owed[1] > 0];

    // Cells that are still body *after* this step. A tail that's moving on
    // leaves its cell free, so chasing a tail exactly is legal — that's the
    // difference between snake and a maze.
    const blocked = new Set<number>();
    for (const seat of [0, 1] as const) {
      const body = turned[seat].body;
      const upto = keepTail[seat] ? body.length : body.length - 1;
      for (let i = 0; i < upto; i++) blocked.add(key(body[i].x, body[i].y));
    }

    const dead: [boolean, boolean] = [false, false];
    for (const seat of [0, 1] as const) {
      const h = heads[seat];
      if (!inBounds(h) || blocked.has(key(h.x, h.y))) dead[seat] = true;
    }
    // Two heads into the same cell kills both — the round is a draw.
    if (heads[0].x === heads[1].x && heads[0].y === heads[1].y) {
      dead[0] = true;
      dead[1] = true;
    }

    const snakes: [Snake, Snake] = [turned[0], turned[1]];
    for (const seat of [0, 1] as const) {
      if (dead[seat]) {
        // A dead snake freezes where it crashed, so the intermission shows why.
        snakes[seat] = { ...turned[seat], alive: false };
        continue;
      }
      const body = turned[seat].body;
      const kept = keepTail[seat] ? body : body.slice(0, body.length - 1);
      snakes[seat] = {
        ...turned[seat],
        body: [heads[seat], ...kept],
        grow: keepTail[seat] ? owed[seat] - 1 : 0,
      };
    }

    let rng = world.rng;
    let pellets = world.pellets.filter((_, i) => i !== eaten[0] && i !== eaten[1]);
    while (pellets.length < PELLET_COUNT) {
      const spot = pickFree(snakes, pellets, rng);
      if (spot === null) break;
      rng = spot.rng;
      pellets = [...pellets, spot.cell];
    }

    const next: SnakeWorld = {
      ...world,
      tick: world.tick + 1,
      rng,
      snakes,
      pellets,
      roundTick,
      stepEvery,
      stepIn: stepEvery,
    };

    if (dead[0] || dead[1]) {
      return endRound(next, dead[0] && dead[1] ? null : dead[0] ? 1 : 0);
    }
    if (roundTick >= ROUND_TICKS) {
      // Out of time: length is the tiebreak, since it's the only thing either
      // player was doing anything about.
      const a = snakes[0].body.length;
      const b = snakes[1].body.length;
      return endRound(next, a === b ? null : a > b ? 0 : 1);
    }
    return next;
  },

  result(world): GameResult {
    return world.over ? { over: true, winner: world.winner } : { over: false };
  },

  /**
   * Grid games reconcile differently from Pong. A snake's position isn't a
   * smooth value that can be nudged — it's a list of cells that decides who
   * died and which pellet went where. Keeping the guest's predicted body would
   * let the two peers disagree about whether the guest is *alive*, which is a
   * far worse lie than a late turn. So the host's world is taken wholesale.
   *
   * What is kept is the viewer's own queued turns: those come from a keypress
   * the host may not have received yet, and the snapshot's empty queue would
   * otherwise swallow a turn the player has already made. Everything visible —
   * bodies, pellets, deaths, the clock — stays the host's call, and the stage's
   * between-step interpolation covers the 50ms.
   */
  reconcile(predicted, authoritative, viewer) {
    const pending = predicted.snakes[viewer].queue;
    if (pending.length === 0 || authoritative.intermission > 0 || authoritative.over) {
      return authoritative;
    }
    const round = authoritative.round;
    let mine = authoritative.snakes[viewer];
    for (const dir of pending) mine = enqueue(mine, { dir, round }, round);
    if (mine === authoritative.snakes[viewer]) return authoritative;

    const snakes: [Snake, Snake] = [authoritative.snakes[0], authoritative.snakes[1]];
    snakes[viewer] = mine;
    return { ...authoritative, snakes };
  },

  statusFor(world, viewer) {
    if (world.over) {
      if (world.winner === null) return "Match drawn";
      return world.winner === viewer ? "You take the match" : "Your opponent takes the match";
    }
    if (world.intermission > 0) {
      if (world.lastRoundWinner === null) return "Head-on — the round is a draw";
      return world.lastRoundWinner === viewer ? "Round won" : "Round lost";
    }
    const mine = world.scores[viewer];
    const theirs = world.scores[viewer === 0 ? 1 : 0];
    if (mine === WIN_ROUNDS - 1 && mine > theirs) return "Match point";
    if (theirs === WIN_ROUNDS - 1 && theirs > mine) return "Match point against you";
    return `Round ${world.round} · ${mine}–${theirs}`;
  },
};
