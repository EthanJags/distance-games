import type { GameResult, RealtimeGameDef, Seat } from "@/games/types";

/* ------------------------------------------------------------------ *
 * Snake — two to four snakes, one grid.
 *
 * The simulation is a lockstep grid: `dt` never moves anything. Snakes
 * advance one cell every `stepEvery` ticks, and every timer in here is
 * an integer tick counter, so every peer agrees on the exact tick a
 * snake turns, eats or dies. Wall-clock would put them in different
 * cells within a minute.
 *
 * Everything is pure — no Math.random, no Date.now, no module state.
 * Pellets come from an xorshift threaded through the world, so every
 * peer rolls the same cell on the same tick. Bodies are arrays, which
 * makes mutation easy to do by accident: every write here builds a new
 * array rather than pushing into the one it was handed.
 *
 * The duel is the two-seat case of the royale and behaves exactly as it
 * always did: same opening, same deaths, same scoring.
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
/** A round nobody survives scores nobody, so the match needs a floor. */
export const MAX_ROUNDS = 9;
/** 60s. On expiry the longest snake takes the round — a stalemate can't run forever. */
export const ROUND_TICKS = 60 * 60;
/** 1.5s of frozen board between rounds, so you can see what killed you. */
export const INTERMISSION_TICKS = 90;

/** Seat colours in words. The stage paints them; the status line names them. */
export const SEAT_WORDS = ["red", "blue", "yellow", "black"] as const;

/* ---- pace ---------------------------------------------------------------- */

/** Ticks per cell at the start of a round: ~8.5 cells/sec. */
const STEP_START = 7;
/** The floor, ~15 cells/sec. Fast enough that a long snake is genuinely in the way. */
const STEP_MIN = 4;
/** One tick comes off the cadence every ten seconds of round time. */
const SPEEDUP_EVERY = 600;

export const START_LEN = 4;
/**
 * Two pellets whatever the seat count. Four snakes racing for the same two is
 * the point of a royale, and holding the count down also holds the *total*
 * growth rate down — three seats' worth of extra body on one board fills it
 * quickly enough without help.
 */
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
 * Every seat carries its own stamp, so one seat's stale direction can never be
 * read as another's turn.
 */
export type SnakeInput = { dir: Dir | null; round: number };

export type SnakeWorld = {
  tick: number;
  /** xorshift32 state. Never zero. */
  rng: number;
  /** One per seat. `snakes.length` is the match's player count. */
  snakes: Snake[];
  pellets: Cell[];
  /** Ticks until the next grid step. Counts down to zero, then the snakes move. */
  stepIn: number;
  /** Ticks between grid steps right now. Shrinks as the round goes on. */
  stepEvery: number;
  /** Ticks elapsed in this round — drives both the speed ramp and the timeout. */
  roundTick: number;
  /** Rounds won, indexed by seat. */
  scores: number[];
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

type Spawn = { x: number; y: number; dir: Dir };

/**
 * Cells a three- or four-way opening gives every snake before the wall ahead
 * of it forces a turn. The duel deals both seats twelve, and dealing one seat
 * more than another is a real edge: on the opening cadence each cell is about
 * an eighth of a second of thinking.
 */
const RUNWAY = 15;

/**
 * Openings, one table per seat count. Every snake starts facing away from a
 * fight it did not choose, so nobody spends the opening of a round escaping a
 * head-on they were dealt.
 *
 * Two is the original duel, untouched: opposite sides, running away from each
 * other, mirrored through the centre so neither seat has the better half.
 *
 * Three and four can't be mirrored pairs, so they're pursuit rings instead —
 * every snake runs along an edge in the same clockwise sense, chasing the one
 * ahead and chased by the one behind. That makes the seats symmetric by
 * rotation rather than reflection: each has exactly one snake in front and one
 * behind, no two ever face each other, and — because the runway is what pins
 * the coordinate each one starts on — all of them meet a wall on the same step.
 * Four is exactly a half-turn symmetric: seats 0 and 2 are the same opening
 * rotated through the centre, as are 1 and 3.
 */
const SPAWNS: Record<number, readonly Spawn[]> = {
  2: [
    { x: 5, y: 12, dir: 3 },
    { x: COLS - 6, y: ROWS - 13, dir: 1 },
  ],
  3: [
    { x: 4, y: RUNWAY, dir: 3 }, // left, up the left edge
    { x: COLS - 1 - RUNWAY, y: 3, dir: 0 }, // top, right along the top
    { x: RUNWAY, y: ROWS - 3, dir: 2 }, // bottom, left along the bottom
  ],
  4: [
    { x: COLS - 1 - RUNWAY, y: 4, dir: 0 }, // right along the top
    { x: COLS - 5, y: ROWS - 1 - RUNWAY, dir: 1 }, // down the right edge
    { x: RUNWAY, y: ROWS - 5, dir: 2 }, // left along the bottom
    { x: 4, y: RUNWAY, dir: 3 }, // up the left edge
  ],
};

export const SEAT_COUNTS: readonly number[] = [2, 3, 4];

/** Anything the room can't seat falls back to the duel. */
function seatCount(playerCount: number | undefined): number {
  const n = Math.round(playerCount ?? 2);
  return SPAWNS[n] === undefined ? 2 : n;
}

function makeSnake(seat: Seat, count: number): Snake {
  const spawn = SPAWNS[count][seat];
  const step = DIRS[spawn.dir];
  const body: Cell[] = [];
  // The tail trails behind the head, so a snake never starts inside itself.
  for (let i = 0; i < START_LEN; i++) {
    body.push({ x: spawn.x - step.x * i, y: spawn.y - step.y * i });
  }
  return { body, dir: spawn.dir, queue: [], grow: 0, alive: true };
}

function makeSnakes(count: number): Snake[] {
  return Array.from({ length: count }, (_, seat) => makeSnake(seat, count));
}

/**
 * Picks a free cell for a pellet. Enumerating the free cells rather than
 * rejection-sampling keeps the number of PRNG draws fixed — one — so peers
 * can't fall out of step over how many rolls a crowded board took. Four snakes
 * make the board crowdeder than two, so this matters more, not less.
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
  const snakes = makeSnakes(world.snakes.length);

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

/** The one highest score, or null when the lead is shared. */
function soleLeader(scores: readonly number[]): Seat | null {
  let best = -1;
  let leader: Seat | null = null;
  for (let s = 0; s < scores.length; s++) {
    if (scores[s] > best) {
      best = scores[s];
      leader = s;
    } else if (scores[s] === best) {
      leader = null;
    }
  }
  return leader;
}

/**
 * Books a round result. A draw scores nobody, so `MAX_ROUNDS` is the backstop
 * that stops a table of suicidal players playing forever.
 */
function endRound(world: SnakeWorld, winner: Seat | null): SnakeWorld {
  const scores = world.scores.slice();
  if (winner !== null) scores[winner] += 1;

  const reached = scores.findIndex((s) => s >= WIN_ROUNDS);
  const matchWinner: Seat | null = reached >= 0 ? reached : null;
  const exhausted = world.round >= MAX_ROUNDS;
  const over = matchWinner !== null || exhausted;

  return {
    ...world,
    scores,
    lastRoundWinner: winner,
    intermission: over ? 0 : INTERMISSION_TICKS,
    over,
    winner: over ? (matchWinner ?? soleLeader(scores)) : null,
  };
}

function seatName(seat: Seat): string {
  const word = SEAT_WORDS[seat] ?? `seat ${seat + 1}`;
  return word[0].toUpperCase() + word.slice(1);
}

/* ---- bot ----------------------------------------------------------------- */

/**
 * Free cells the space check counts before it stops caring. A snake needs
 * somewhere to put its own length; past that, roomy and enormous lead to the
 * same move, and a royale runs three of these inside one animation frame.
 */
const BOT_FLOOD_CAP = 64;
/** Slack over its own length before the bot calls a route a pocket. */
const BOT_ROOM_SLACK = 3;
/** Added to a pellet another head would reach first — a race you lose is a wasted trip. */
const BOT_RACE_PENALTY = 12;

/* ---- the game ------------------------------------------------------------ */

export const snake: RealtimeGameDef<SnakeWorld, SnakeInput> = {
  kind: "realtime",
  id: "snake",
  name: "Snake",
  tagline: "Last snake on the grid",
  blurb:
    "Steer your snake with the arrow keys, eat the yellow pellets and grow. Hit a wall or any body — yours or anyone else's — and you're out. The last snake alive takes the round, and the first to three rounds takes the match.",
  estMinutes: 6,
  seats: SEAT_COUNTS,

  dt: 1 / 60,
  width: FIELD_W,
  height: FIELD_H,

  createWorld(seed, playerCount) {
    const count = seatCount(playerCount);
    const base: SnakeWorld = {
      tick: 0,
      rng: (seed | 0) === 0 ? 0x9e3779b9 | 0 : seed | 0,
      snakes: makeSnakes(count),
      pellets: [],
      stepIn: STEP_START,
      stepEvery: STEP_START,
      roundTick: 0,
      scores: Array<number>(count).fill(0),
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

    const count = world.snakes.length;

    // Turns are taken every tick, not only on a grid step, so a press made
    // between two steps is buffered rather than dropped. A snake that died
    // earlier in the round is scenery and takes no more orders.
    const queued = world.snakes.map((s, seat) =>
      s.alive ? enqueue(s, inputs[seat], world.round) : s
    );

    const roundTick = world.roundTick + 1;
    const stepEvery = stepEveryFor(roundTick);
    // Clamping matters on the tick the cadence quickens: the pending countdown
    // may be longer than the new interval.
    const stepIn = Math.min(world.stepIn, stepEvery) - 1;

    if (stepIn > 0) {
      return { ...world, tick: world.tick + 1, snakes: queued, roundTick, stepEvery, stepIn };
    }

    /* --- one grid step --- */

    const turned = queued.map((s) => (s.alive ? applyTurn(s) : s));
    const heads: Cell[] = turned.map((s) =>
      s.alive ? { x: s.body[0].x + DIRS[s.dir].x, y: s.body[0].y + DIRS[s.dir].y } : s.body[0]
    );

    const eaten = turned.map((s, seat) =>
      s.alive ? world.pellets.findIndex((p) => p.x === heads[seat].x && p.y === heads[seat].y) : -1
    );
    const owed = turned.map((s, seat) => s.grow + (eaten[seat] >= 0 ? PELLET_GROW : 0));
    // Cells that are still body *after* this step. A tail that's moving on
    // leaves its cell free, so chasing a tail exactly is legal — that's the
    // difference between snake and a maze. A corpse never moves on, so all of
    // it stays solid: the wreck of a snake is a wall for whoever is left.
    const keepTail = turned.map((s, seat) => !s.alive || owed[seat] > 0);

    const blocked = new Set<number>();
    for (let seat = 0; seat < count; seat++) {
      const body = turned[seat].body;
      const upto = keepTail[seat] ? body.length : body.length - 1;
      for (let i = 0; i < upto; i++) blocked.add(key(body[i].x, body[i].y));
    }

    const dead = turned.map((s) => !s.alive);
    for (let seat = 0; seat < count; seat++) {
      if (dead[seat]) continue;
      const h = heads[seat];
      if (!inBounds(h) || blocked.has(key(h.x, h.y))) dead[seat] = true;
    }
    // Heads into the same cell kill everyone who wanted it. Two snakes is the
    // duel's mutual kill; three is the same rule and the same reasoning — the
    // cell holds one snake, nothing distinguishes the claimants, and picking a
    // survivor by seat order would hand seat 0 a collision it didn't win.
    // Only cells on the board are contested; a head already over the edge is
    // dead against the wall, not against whoever else went over with it.
    const claims = new Map<number, Seat[]>();
    for (let seat = 0; seat < count; seat++) {
      if (!turned[seat].alive || !inBounds(heads[seat])) continue;
      const k = key(heads[seat].x, heads[seat].y);
      const seats = claims.get(k);
      if (seats === undefined) claims.set(k, [seat]);
      else seats.push(seat);
    }
    for (const seats of claims.values()) {
      if (seats.length < 2) continue;
      for (const seat of seats) dead[seat] = true;
    }

    const snakes = turned.map((s, seat) => {
      // Already a corpse before this step: it stays exactly where it fell.
      if (!s.alive) return s;
      // A snake that died freezes where it crashed, so the intermission shows why.
      if (dead[seat]) return { ...s, alive: false };
      const body = s.body;
      const kept = keepTail[seat] ? body : body.slice(0, body.length - 1);
      return {
        ...s,
        body: [heads[seat], ...kept],
        grow: keepTail[seat] ? owed[seat] - 1 : 0,
      };
    });

    const consumed = new Set(eaten.filter((i) => i >= 0));
    let rng = world.rng;
    let pellets = world.pellets.filter((_, i) => !consumed.has(i));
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

    // The round runs until one snake is left, which in a duel is the tick
    // somebody dies and in a royale is later than that.
    const standing = snakes.reduce((n, s) => n + (s.alive ? 1 : 0), 0);
    if (standing <= 1) {
      return endRound(next, standing === 1 ? snakes.findIndex((s) => s.alive) : null);
    }
    if (roundTick >= ROUND_TICKS) {
      // Out of time: length is the tiebreak, since it's the only thing anyone
      // was doing anything about. Only the living are in the running.
      const lengths = snakes.map((s) => (s.alive ? s.body.length : -1));
      const best = Math.max(...lengths);
      const leaders = lengths.reduce<Seat[]>((acc, n, seat) => {
        if (n === best) acc.push(seat);
        return acc;
      }, []);
      return endRound(next, leaders.length === 1 ? leaders[0] : null);
    }
    return next;
  },

  /**
   * A pellet-seeker that checks it can still get out again.
   *
   * Chasing the nearest pellet is most of a decent snake, and it is also how
   * one dies: it follows the food into a pocket its own body has closed behind
   * it. So every candidate move is costed by a flood fill of the free space it
   * leads into, and a move with less room than the snake is long is refused
   * while any other move has room.
   *
   * The fill is bounded, which is both the budget and the flaw — past
   * `BOT_FLOOD_CAP` cells it cannot tell an open board from a large region that
   * is already closed, so a long enough trap still works on it.
   *
   * It thinks only on the tick a grid step lands. On the four to six ticks in
   * between, `enqueue` drops the answer anyway for matching the direction the
   * snake is already going, so there is nothing there to pay for.
   */
  bot(world, seat) {
    const idle: SnakeInput = { dir: null, round: world.round };
    const me = world.snakes[seat];
    if (world.over || world.intermission > 0 || !me.alive || world.stepIn > 1) return idle;

    const head = me.body[0];

    // Cells that are still body *after* this step, scored exactly as the step
    // scores them: a tail moving on frees its cell, a wreck never does.
    const blocked = new Set<number>();
    for (const s of world.snakes) {
      const upto = !s.alive || s.grow > 0 ? s.body.length : s.body.length - 1;
      for (let i = 0; i < upto; i++) blocked.add(key(s.body[i].x, s.body[i].y));
    }
    // Every cell another live head could take this step. A head-on scores
    // nobody, so conceding these costs nothing while anything else is open.
    const contested = new Set<number>();
    for (let i = 0; i < world.snakes.length; i++) {
      const other = world.snakes[i];
      if (i === seat || !other.alive) continue;
      for (let d = 0; d < 4; d++) {
        if (d === opposite(other.dir)) continue;
        const c = { x: other.body[0].x + DIRS[d].x, y: other.body[0].y + DIRS[d].y };
        if (inBounds(c)) contested.add(key(c.x, c.y));
      }
    }

    /** Free cells reachable from one cell, counted no further than `cap`. */
    const room = (sx: number, sy: number, cap: number): number => {
      const seen = new Uint8Array(COLS * ROWS);
      const queue = [key(sx, sy)];
      seen[queue[0]] = 1;
      let found = 0;
      for (let qi = 0; qi < queue.length && found < cap; qi++) {
        const c = queue[qi];
        found += 1;
        const cx = c % COLS;
        const cy = (c - cx) / COLS;
        for (const step of DIRS) {
          const nx = cx + step.x;
          const ny = cy + step.y;
          if (nx < 0 || ny < 0 || nx >= COLS || ny >= ROWS) continue;
          const nk = key(nx, ny);
          if (seen[nk] === 1 || blocked.has(nk)) continue;
          seen[nk] = 1;
          queue.push(nk);
        }
      }
      return found;
    };

    const passable = (d: Dir, avoidHead: boolean): boolean => {
      const nx = head.x + DIRS[d].x;
      const ny = head.y + DIRS[d].y;
      if (nx < 0 || ny < 0 || nx >= COLS || ny >= ROWS) return false;
      if (blocked.has(key(nx, ny))) return false;
      return !(avoidHead && contested.has(key(nx, ny)));
    };

    // The pellet it would get to first. Losing the race is worth a detour, not
    // a commitment, so the loss is priced rather than forbidden.
    let target: Cell = head;
    let best = Infinity;
    for (const pellet of world.pellets) {
      const mineDist = Math.abs(pellet.x - head.x) + Math.abs(pellet.y - head.y);
      let theirs = Infinity;
      for (let i = 0; i < world.snakes.length; i++) {
        const other = world.snakes[i];
        if (i === seat || !other.alive) continue;
        const d = Math.abs(pellet.x - other.body[0].x) + Math.abs(pellet.y - other.body[0].y);
        if (d < theirs) theirs = d;
      }
      const cost = mineDist + (mineDist > theirs ? BOT_RACE_PENALTY : 0);
      if (cost < best) {
        best = cost;
        target = pellet;
      }
    }

    // Toward the pellet on its longer axis first, then anything at all that
    // keeps the snake alive, preferring to hold its line.
    const dx = target.x - head.x;
    const dy = target.y - head.y;
    const wishes: Dir[] = [];
    if (Math.abs(dx) >= Math.abs(dy)) {
      if (dx !== 0) wishes.push(dx > 0 ? 0 : 2);
      if (dy !== 0) wishes.push(dy > 0 ? 1 : 3);
    } else {
      if (dy !== 0) wishes.push(dy > 0 ? 1 : 3);
      if (dx !== 0) wishes.push(dx > 0 ? 0 : 2);
    }
    for (const d of [me.dir, 0, 1, 2, 3] as Dir[]) if (!wishes.includes(d)) wishes.push(d);

    const need = Math.min(BOT_FLOOD_CAP, me.body.length + me.grow + BOT_ROOM_SLACK);
    for (const avoidHead of [true, false]) {
      let widest: Dir | null = null;
      let widestRoom = -1;
      for (const d of wishes) {
        if (d === opposite(me.dir) || !passable(d, avoidHead)) continue;
        const space = room(head.x + DIRS[d].x, head.y + DIRS[d].y, need);
        // First wish with somewhere to go wins; otherwise take the biggest
        // pocket on offer, because dying later is strictly better than now.
        if (space >= need) return { dir: d, round: world.round };
        if (space > widestRoom) {
          widestRoom = space;
          widest = d;
        }
      }
      if (widest !== null) return { dir: widest, round: world.round };
    }
    return idle;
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
    const mineNow = authoritative.snakes[viewer];
    const pending = predicted.snakes[viewer]?.queue ?? [];
    if (
      mineNow === undefined ||
      pending.length === 0 ||
      authoritative.intermission > 0 ||
      authoritative.over
    ) {
      return authoritative;
    }
    const round = authoritative.round;
    let mine = mineNow;
    for (const dir of pending) mine = enqueue(mine, { dir, round }, round);
    if (mine === mineNow) return authoritative;

    const snakes = authoritative.snakes.slice();
    snakes[viewer] = mine;
    return { ...authoritative, snakes };
  },

  statusFor(world, viewer) {
    const count = world.snakes.length;
    if (world.over) {
      if (world.winner === null) return "Match drawn";
      if (world.winner === viewer) return "You take the match";
      return count === 2
        ? "Your opponent takes the match"
        : `${seatName(world.winner)} takes the match`;
    }
    if (world.intermission > 0) {
      if (world.lastRoundWinner === null) {
        return count === 2 ? "Head-on — the round is a draw" : "Nobody survived the round";
      }
      if (world.lastRoundWinner === viewer) return "Round won";
      return count === 2 ? "Round lost" : `${seatName(world.lastRoundWinner)} takes the round`;
    }
    const mine = world.scores[viewer];
    let best = -1;
    for (let s = 0; s < count; s++) if (s !== viewer && world.scores[s] > best) best = world.scores[s];
    if (mine === WIN_ROUNDS - 1 && mine > best) return "Match point";
    if (best === WIN_ROUNDS - 1 && best > mine) return "Match point against you";
    if (count === 2) return `Round ${world.round} · ${mine}–${world.scores[viewer === 0 ? 1 : 0]}`;
    return `Round ${world.round} · ${world.scores.join("–")}`;
  },
};
