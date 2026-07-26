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
