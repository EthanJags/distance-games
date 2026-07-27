import type { GameDef, GameResult, MoveOutcome, PlayerIndex } from "../types";

export const BS_SIZE = 10;

export const BS_FLEET = [
  { name: "Carrier", size: 5 },
  { name: "Battleship", size: 4 },
  { name: "Cruiser", size: 3 },
  { name: "Submarine", size: 3 },
  { name: "Destroyer", size: 2 },
] as const;

export const BS_TOTAL_CELLS = BS_FLEET.reduce((n, s) => n + s.size, 0); // 17

export type Ship = { name: string; size: number; cells: number[] };
export type Placement = { r: number; c: number; dir: "h" | "v" };

export type BattleshipState = {
  phase: "placing" | "firing" | "over";
  /** null until that player submits a valid fleet. */
  fleets: [Ship[] | null, Ship[] | null];
  /** shots[p] = board indices player p has fired at their opponent, in order. */
  shots: [number[], number[]];
  turn: PlayerIndex;
  winner: PlayerIndex | null;
  lastShot: { by: PlayerIndex; idx: number; hit: boolean; sunk: string | null } | null;
};

export type BattleshipMove =
  | { type: "place"; placements: Placement[] }
  | { type: "fire"; idx: number };

/** What a player is allowed to know. Opponent ships stay hidden until sunk. */
export type BattleshipView = {
  phase: BattleshipState["phase"];
  turn: PlayerIndex;
  winner: PlayerIndex | null;
  submitted: [boolean, boolean];
  myFleet: Ship[] | null;
  /** Shots the opponent has fired at me. */
  incoming: { idx: number; hit: boolean }[];
  /** Shots I have fired at the opponent. */
  outgoing: { idx: number; hit: boolean }[];
  /** Enemy ships revealed only once completely sunk. */
  enemySunk: Ship[];
  myShipsRemaining: number;
  enemyShipsRemaining: number;
  lastShot: BattleshipState["lastShot"];
};

export function cellsFor(p: Placement, size: number): number[] {
  const cells: number[] = [];
  for (let i = 0; i < size; i++) {
    const r = p.dir === "v" ? p.r + i : p.r;
    const c = p.dir === "h" ? p.c + i : p.c;
    if (r < 0 || r >= BS_SIZE || c < 0 || c >= BS_SIZE) return [];
    cells.push(r * BS_SIZE + c);
  }
  return cells;
}

/** Validates a full fleet: right ships, in bounds, no overlaps. */
export function buildFleet(placements: Placement[]): { ok: true; fleet: Ship[] } | { ok: false; error: string } {
  if (!Array.isArray(placements) || placements.length !== BS_FLEET.length) {
    return { ok: false, error: "You must place every ship" };
  }
  const used = new Set<number>();
  const fleet: Ship[] = [];

  for (let i = 0; i < BS_FLEET.length; i++) {
    const spec = BS_FLEET[i];
    const p = placements[i];
    if (!p || (p.dir !== "h" && p.dir !== "v") || !Number.isInteger(p.r) || !Number.isInteger(p.c)) {
      return { ok: false, error: `Invalid placement for ${spec.name}` };
    }
    const cells = cellsFor(p, spec.size);
    if (cells.length === 0) return { ok: false, error: `${spec.name} is off the board` };
    for (const cell of cells) {
      if (used.has(cell)) return { ok: false, error: `${spec.name} overlaps another ship` };
      used.add(cell);
    }
    fleet.push({ name: spec.name, size: spec.size, cells });
  }
  return { ok: true, fleet };
}

/** Used client-side for the "randomize" button. */
export function randomFleet(): Placement[] {
  const placements: Placement[] = [];
  const used = new Set<number>();
  for (const spec of BS_FLEET) {
    for (;;) {
      const dir: "h" | "v" = Math.random() < 0.5 ? "h" : "v";
      const r = Math.floor(Math.random() * (dir === "v" ? BS_SIZE - spec.size + 1 : BS_SIZE));
      const c = Math.floor(Math.random() * (dir === "h" ? BS_SIZE - spec.size + 1 : BS_SIZE));
      const cells = cellsFor({ r, c, dir }, spec.size);
      if (cells.length === 0 || cells.some((x) => used.has(x))) continue;
      cells.forEach((x) => used.add(x));
      placements.push({ r, c, dir });
      break;
    }
  }
  return placements;
}

/* ------------------------------------------------------------------ *
 * The solo opponent
 *
 * Everything below reads a `BattleshipView` and nothing else. `bot` projects
 * the state through `view` on its first line and never touches the raw state
 * again, so the opponent's un-sunk ships are unreachable to it by construction
 * rather than by discipline — the same projection the network would send.
 * ------------------------------------------------------------------ */

const DIRS = [
  { dr: 0, dc: 1 },
  { dr: 0, dc: -1 },
  { dr: 1, dc: 0 },
  { dr: -1, dc: 0 },
] as const;

/** Neighbour of `idx`, or null off the edge. Row-aware, so ±1 can't wrap. */
function stepCell(idx: number, dr: number, dc: number): number | null {
  const r = Math.floor(idx / BS_SIZE) + dr;
  const c = (idx % BS_SIZE) + dc;
  if (r < 0 || r >= BS_SIZE || c < 0 || c >= BS_SIZE) return null;
  return r * BS_SIZE + c;
}

/** FNV-ish mix. Used to seed choices from data, never from `Math.random()`. */
function mix(seed: number, value: number): number {
  return Math.imul(seed ^ (value + 0x9e3779b9), 16777619) >>> 0;
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Layout variety has to come from somewhere and the state at setup time is the
 * same every game — empty boards, no shots, nothing to hash. A module counter
 * is the one source left that is still reproducible from a cold start, which
 * `Math.random()` is not.
 */
let layoutSeed = 0x5eed;

/** Rows of ships down the left edge. Only reached if the search somehow fails. */
const FALLBACK_FLEET: Placement[] = BS_FLEET.map((_, i) => ({ r: i * 2, c: 0, dir: "h" as const }));

/**
 * A fleet that avoids touching itself. Ships packed against each other die
 * together — the shots that sink one are already probing the next — so spread
 * placements are picked first and overlapping-adjacency is only accepted when
 * nothing else fits.
 */
function botFleet(rng: () => number): Placement[] {
  const used = new Set<number>();
  const crowded = new Set<number>();
  const out: Placement[] = [];

  for (const spec of BS_FLEET) {
    const spaced: Placement[] = [];
    const any: Placement[] = [];
    for (const dir of ["h", "v"] as const) {
      for (let r = 0; r < BS_SIZE; r++) {
        for (let c = 0; c < BS_SIZE; c++) {
          const cells = cellsFor({ r, c, dir }, spec.size);
          if (cells.length === 0 || cells.some((x) => used.has(x))) continue;
          any.push({ r, c, dir });
          if (!cells.some((x) => crowded.has(x))) spaced.push({ r, c, dir });
        }
      }
    }
    const pool = spaced.length > 0 ? spaced : any;
    if (pool.length === 0) return FALLBACK_FLEET;
    const pick = pool[Math.floor(rng() * pool.length)];
    out.push(pick);
    for (const cell of cellsFor(pick, spec.size)) {
      used.add(cell);
      crowded.add(cell);
      for (const d of DIRS) {
        const n = stepCell(cell, d.dr, d.dc);
        if (n !== null) crowded.add(n);
      }
    }
  }
  return out;
}

/** Enemy ship sizes still afloat, taken from what sinking has revealed. */
function afloatSizes(sunk: readonly Ship[]): number[] {
  const sizes: number[] = BS_FLEET.map((s) => s.size);
  for (const ship of sunk) {
    const i = sizes.indexOf(ship.size);
    if (i >= 0) sizes.splice(i, 1);
  }
  return sizes;
}

/**
 * How many ways the ships still afloat could cover each cell, given the misses
 * and wrecks already on the board. This is what makes the hunt a search rather
 * than a sweep: edges and cramped water score low, open middle water scores
 * high, and a cell no remaining ship can reach scores zero and is never fired
 * at.
 */
function density(fired: Set<number>, blocked: Set<number>, sizes: readonly number[]): number[] {
  const map = new Array<number>(BS_SIZE * BS_SIZE).fill(0);
  for (const size of sizes) {
    for (const dir of ["h", "v"] as const) {
      for (let r = 0; r < BS_SIZE; r++) {
        for (let c = 0; c < BS_SIZE; c++) {
          const cells = cellsFor({ r, c, dir }, size);
          if (cells.length === 0 || cells.some((x) => blocked.has(x))) continue;
          for (const cell of cells) if (!fired.has(cell)) map[cell] += 1;
        }
      }
    }
  }
  return map;
}

function sunkShips(fleet: Ship[], incoming: Set<number>): Ship[] {
  return fleet.filter((s) => s.cells.every((c) => incoming.has(c)));
}

function allSunk(fleet: Ship[], incoming: Set<number>): boolean {
  return fleet.every((s) => s.cells.every((c) => incoming.has(c)));
}

export const battleship: GameDef<BattleshipState, BattleshipMove, BattleshipView> = {
  id: "battleship",
  name: "Battleship",
  tagline: "Hidden fleets, blind fire",
  blurb: "Place five ships in secret, then take turns firing. The server keeps each fleet hidden — you only see a ship when you sink it.",
  estMinutes: 12,

  createInitial(firstPlayer): BattleshipState {
    return {
      phase: "placing",
      fleets: [null, null],
      shots: [[], []],
      turn: firstPlayer,
      winner: null,
      lastShot: null,
    };
  },

  currentPlayer(state) {
    // During setup both players act at once, so nobody "has the turn".
    if (state.phase !== "firing") return null;
    return state.turn;
  },

  applyMove(state, player, move): MoveOutcome<BattleshipState> {
    if (!move || typeof move !== "object") return { ok: false, error: "Invalid move" };

    if (move.type === "place") {
      if (state.phase !== "placing") return { ok: false, error: "Ships are already locked in" };
      if (state.fleets[player]) return { ok: false, error: "You already placed your fleet" };

      const built = buildFleet(move.placements);
      if (!built.ok) return { ok: false, error: built.error };

      const fleets: [Ship[] | null, Ship[] | null] = [state.fleets[0], state.fleets[1]];
      fleets[player] = built.fleet;
      const bothReady = fleets[0] !== null && fleets[1] !== null;

      return {
        ok: true,
        state: { ...state, fleets, phase: bothReady ? "firing" : "placing" },
      };
    }

    if (move.type === "fire") {
      if (state.phase === "placing") return { ok: false, error: "Waiting for both fleets" };
      if (state.phase === "over") return { ok: false, error: "Game is already over" };
      if (state.turn !== player) return { ok: false, error: "Not your turn" };

      const idx = move.idx;
      if (!Number.isInteger(idx) || idx < 0 || idx >= BS_SIZE * BS_SIZE) {
        return { ok: false, error: "Invalid target" };
      }
      if (state.shots[player].includes(idx)) return { ok: false, error: "You already fired there" };

      const opponent: PlayerIndex = player === 0 ? 1 : 0;
      const enemyFleet = state.fleets[opponent];
      if (!enemyFleet) return { ok: false, error: "Opponent has no fleet" };

      const shots: [number[], number[]] = [state.shots[0].slice(), state.shots[1].slice()];
      shots[player].push(idx);
      const fired = new Set(shots[player]);

      const hitShip = enemyFleet.find((s) => s.cells.includes(idx));
      const hit = Boolean(hitShip);
      const sunk = hitShip && hitShip.cells.every((c) => fired.has(c)) ? hitShip.name : null;
      const won = allSunk(enemyFleet, fired);

      return {
        ok: true,
        state: {
          ...state,
          shots,
          // Classic rules: the turn passes whether you hit or miss.
          turn: won ? player : opponent,
          phase: won ? "over" : "firing",
          winner: won ? player : null,
          lastShot: { by: player, idx, hit, sunk },
        },
      };
    }

    return { ok: false, error: "Unknown move" };
  },

  /**
   * Hunt and target, on what this seat is allowed to know.
   *
   * The first line is the whole honesty argument: the state is projected
   * through `view` and the raw state is never read again, so the opponent's
   * un-sunk ships are not in scope. Every decision below comes from this seat's
   * own shots, their hit/miss results, and the wrecks sinking has revealed.
   *
   * Setup is simultaneous, so the bot answers a `place` here and returns null
   * once its fleet is in — the shell is still sitting on the placing phase
   * waiting for the human, and a second fleet would be rejected.
   */
  bot(state, seat): BattleshipMove | null {
    const v = battleship.view(state, seat);

    if (v.phase === "placing") {
      if (v.submitted[seat]) return null;
      layoutSeed = mix(layoutSeed, seat + 1);
      return { type: "place", placements: botFleet(mulberry32(layoutSeed)) };
    }
    if (v.phase !== "firing" || v.turn !== seat) return null;

    const fired = new Set(v.outgoing.map((s) => s.idx));
    const wrecks = new Set(v.enemySunk.flatMap((s) => s.cells));
    // Hits not accounted for by a sunk ship: something is still floating there.
    const live = v.outgoing.filter((s) => s.hit && !wrecks.has(s.idx)).map((s) => s.idx);
    const liveSet = new Set(live);
    const blocked = new Set<number>(wrecks);
    for (const s of v.outgoing) if (!s.hit) blocked.add(s.idx);

    const sizes = afloatSizes(v.enemySunk);
    const map = density(fired, blocked, sizes);
    const longest = sizes.length > 0 ? Math.max(...sizes) : 0;

    /*
      Ties need a tie-break, and it has to be stable for a whole game or the bot
      would wander. Its own fleet is the only per-game constant this seat owns
      outright — hashing that gives variety between games without reaching for
      anything it shouldn't see.
    */
    let seed = mix(0x9e37, seat);
    for (const ship of v.myFleet ?? []) for (const cell of ship.cells) seed = mix(seed, cell);
    const jitter = (cell: number) => (mix(seed, cell) / 4294967296) * 0.5;

    // Target: work outward from live hits.
    let target = -1;
    let targetScore = -Infinity;
    for (const hit of live) {
      for (const d of DIRS) {
        const next = stepCell(hit, d.dr, d.dc);
        // Zero density means no surviving ship can even reach the cell.
        if (next === null || fired.has(next) || map[next] === 0) continue;
        // Length of the hit run leading into this cell, from the far side.
        let run = 1;
        for (let p = stepCell(hit, -d.dr, -d.dc); p !== null && liveSet.has(p); ) {
          run++;
          p = stepCell(p, -d.dr, -d.dc);
        }
        // Two hits in a line are a ship's axis: follow it before probing sideways.
        let score = run >= 2 ? 1000 * run : 100;
        // Unless nothing left afloat is long enough to be that ship.
        if (run + 1 > longest) score -= 900;
        score += map[next] + jitter(next);
        if (score > targetScore) {
          targetScore = score;
          target = next;
        }
      }
    }
    if (target >= 0) return { type: "fire", idx: target };

    /*
      Hunt: the smallest ship afloat spans `stride` cells, so it must cross a
      diagonal lattice of that spacing and the cells off the lattice are wasted
      shots. Ranked, not filtered, so the search still has somewhere to go once
      the lattice is spent.
    */
    const stride = sizes.length > 0 ? Math.min(...sizes) : 2;
    const offset = seed % stride;
    let shot = -1;
    let shotScore = -Infinity;
    for (let cell = 0; cell < BS_SIZE * BS_SIZE; cell++) {
      if (fired.has(cell) || map[cell] === 0) continue;
      const diagonal = ((cell / BS_SIZE) | 0) + (cell % BS_SIZE);
      const score = map[cell] + (diagonal % stride === offset ? 10000 : 0) + jitter(cell);
      if (score > shotScore) {
        shotScore = score;
        shot = cell;
      }
    }
    if (shot >= 0) return { type: "fire", idx: shot };

    // No plausible water left. Legality outranks strategy: take any dry cell.
    for (let cell = 0; cell < BS_SIZE * BS_SIZE; cell++) {
      if (!fired.has(cell)) return { type: "fire", idx: cell };
    }
    return null;
  },

  result(state): GameResult {
    if (state.winner !== null) return { over: true, winner: state.winner };
    return { over: false };
  },

  // The setup phase has no turn, so the generic "your move" text would be wrong.
  statusFor(state, viewer) {
    if (state.phase !== "placing") return null;
    const opponent: PlayerIndex = viewer === 0 ? 1 : 0;
    if (!state.fleets[viewer]) return "Place your fleet.";
    if (!state.fleets[opponent]) return "Fleet locked. Waiting for your opponent to place theirs.";
    return null;
  },

  view(state, viewer): BattleshipView {
    const opponent: PlayerIndex = viewer === 0 ? 1 : 0;
    const myFleet = state.fleets[viewer];
    const enemyFleet = state.fleets[opponent];

    const incomingSet = new Set(state.shots[opponent]);
    const outgoingSet = new Set(state.shots[viewer]);

    const incoming = state.shots[opponent].map((idx) => ({
      idx,
      hit: Boolean(myFleet?.some((s) => s.cells.includes(idx))),
    }));

    const outgoing = state.shots[viewer].map((idx) => ({
      idx,
      hit: Boolean(enemyFleet?.some((s) => s.cells.includes(idx))),
    }));

    // The only enemy ships we're willing to describe are the ones already sunk.
    const enemySunk = enemyFleet ? sunkShips(enemyFleet, outgoingSet) : [];

    return {
      phase: state.phase,
      turn: state.turn,
      winner: state.winner,
      submitted: [state.fleets[0] !== null, state.fleets[1] !== null],
      myFleet,
      incoming,
      outgoing,
      enemySunk,
      myShipsRemaining: myFleet ? myFleet.length - sunkShips(myFleet, incomingSet).length : BS_FLEET.length,
      enemyShipsRemaining: enemyFleet ? enemyFleet.length - enemySunk.length : BS_FLEET.length,
      lastShot: state.lastShot,
    };
  },
};
