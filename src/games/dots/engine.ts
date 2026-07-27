import type { GameDef, GameResult, MoveOutcome, PlayerIndex } from "../types";
import { nextSeat } from "../types";

/** Dots per side. One fewer box per side. */
export const DB_DOTS = 5;
export const DB_BOXES = DB_DOTS - 1; // 4 x 4 = 16 boxes

/** Horizontal edges: DOTS rows x BOXES columns. */
export const DB_H_COUNT = DB_DOTS * DB_BOXES; // 20
/** Vertical edges: BOXES rows x DOTS columns. */
export const DB_V_COUNT = DB_BOXES * DB_DOTS; // 20

export type DotsState = {
  /** h[r * DB_BOXES + c] — the edge below dot-row r, spanning columns c..c+1. null = undrawn. */
  h: (PlayerIndex | null)[];
  /** v[r * DB_DOTS + c] — the edge right of dot-column c, spanning rows r..r+1. null = undrawn. */
  v: (PlayerIndex | null)[];
  /** owner[br * DB_BOXES + bc] */
  owner: (PlayerIndex | null)[];
  turn: PlayerIndex;
  /** One entry per seat. Its length is the only record of the player count. */
  scores: number[];
  lastMove: { type: "h" | "v"; index: number } | null;
  /** Boxes closed by the most recent move, for highlight animations. */
  lastClaimed: number[];
  edgesDrawn: number;
};

export type DotsMove = { type: "h" | "v"; r: number; c: number };

export const DB_TOTAL_EDGES = DB_H_COUNT + DB_V_COUNT;

export function boxEdges(br: number, bc: number) {
  return {
    top: { type: "h" as const, index: br * DB_BOXES + bc },
    bottom: { type: "h" as const, index: (br + 1) * DB_BOXES + bc },
    left: { type: "v" as const, index: br * DB_DOTS + bc },
    right: { type: "v" as const, index: br * DB_DOTS + bc + 1 },
  };
}

function boxIsComplete(
  h: (PlayerIndex | null)[],
  v: (PlayerIndex | null)[],
  br: number,
  bc: number
): boolean {
  const e = boxEdges(br, bc);
  return (
    h[e.top.index] !== null &&
    h[e.bottom.index] !== null &&
    v[e.left.index] !== null &&
    v[e.right.index] !== null
  );
}

/** Boxes that touch a given edge (one on a border, two in the interior). */
function adjacentBoxes(type: "h" | "v", r: number, c: number): [number, number][] {
  const boxes: [number, number][] = [];
  if (type === "h") {
    // A horizontal edge is the bottom of the box above and the top of the box below.
    if (r - 1 >= 0) boxes.push([r - 1, c]);
    if (r < DB_BOXES) boxes.push([r, c]);
  } else {
    // A vertical edge is the right of the box to its left and the left of the box to its right.
    if (c - 1 >= 0) boxes.push([r, c - 1]);
    if (c < DB_BOXES) boxes.push([r, c]);
  }
  return boxes;
}

/* ---- bot ---------------------------------------------------------------- */

type Edge = { type: "h" | "v"; r: number; c: number; index: number };

/** Every line on the board, precomputed. Candidates are this list, filtered. */
const ALL_EDGES: readonly Edge[] = (() => {
  const out: Edge[] = [];
  for (let r = 0; r < DB_DOTS; r++) {
    for (let c = 0; c < DB_BOXES; c++) out.push({ type: "h", r, c, index: r * DB_BOXES + c });
  }
  for (let r = 0; r < DB_BOXES; r++) {
    for (let c = 0; c < DB_DOTS; c++) out.push({ type: "v", r, c, index: r * DB_DOTS + c });
  }
  return out;
})();

/** How many of a box's four sides are drawn. Three means it's one line from falling. */
function sidesDrawn(h: (PlayerIndex | null)[], v: (PlayerIndex | null)[], br: number, bc: number): number {
  const e = boxEdges(br, bc);
  let n = 0;
  if (h[e.top.index] !== null) n++;
  if (h[e.bottom.index] !== null) n++;
  if (v[e.left.index] !== null) n++;
  if (v[e.right.index] !== null) n++;
  return n;
}

/**
 * How many boxes a greedy opponent takes if we play `edge` and then stop.
 *
 * Closing keeps the turn, so a single gift is never a single box — it's the
 * whole chain behind it. Playing out the capture is how the bot tells a
 * two-box mistake from a nine-box one when every move is a mistake.
 */
function boxesConceded(state: DotsState, edge: Edge): number {
  const h = state.h.slice();
  const v = state.v.slice();
  (edge.type === "h" ? h : v)[edge.index] = 0;

  let taken = 0;
  for (;;) {
    let closed = false;
    for (let br = 0; br < DB_BOXES; br++) {
      for (let bc = 0; bc < DB_BOXES; bc++) {
        if (sidesDrawn(h, v, br, bc) !== 3) continue;
        const e = boxEdges(br, bc);
        if (h[e.top.index] === null) h[e.top.index] = 0;
        else if (h[e.bottom.index] === null) h[e.bottom.index] = 0;
        else if (v[e.left.index] === null) v[e.left.index] = 0;
        else v[e.right.index] = 0;
        taken++;
        closed = true;
      }
    }
    if (!closed) return taken;
  }
}

export const dotsAndBoxes: GameDef<DotsState, DotsMove, DotsState> = {
  id: "dots",
  name: "Dots & Boxes",
  tagline: "Close a box, go again",
  blurb: "Draw one line per turn. Complete the fourth side of a box and you claim it — and get another turn.",
  estMinutes: 8,
  seats: [2, 3, 4],

  createInitial(firstPlayer, _gameIndex, playerCount): DotsState {
    return {
      h: Array<PlayerIndex | null>(DB_H_COUNT).fill(null),
      v: Array<PlayerIndex | null>(DB_V_COUNT).fill(null),
      owner: Array<PlayerIndex | null>(DB_BOXES * DB_BOXES).fill(null),
      turn: firstPlayer,
      scores: Array<number>(playerCount).fill(0),
      lastMove: null,
      lastClaimed: [],
      edgesDrawn: 0,
    };
  },

  currentPlayer(state) {
    if (state.edgesDrawn === DB_TOTAL_EDGES) return null;
    return state.turn;
  },

  applyMove(state, player, move): MoveOutcome<DotsState> {
    if (state.edgesDrawn === DB_TOTAL_EDGES) return { ok: false, error: "Game is already over" };
    if (state.turn !== player) return { ok: false, error: "Not your turn" };
    if (!move || (move.type !== "h" && move.type !== "v")) {
      return { ok: false, error: "Invalid line" };
    }

    const { type, r, c } = move;
    const maxR = type === "h" ? DB_DOTS : DB_BOXES;
    const maxC = type === "h" ? DB_BOXES : DB_DOTS;
    if (!Number.isInteger(r) || !Number.isInteger(c) || r < 0 || r >= maxR || c < 0 || c >= maxC) {
      return { ok: false, error: "Invalid line" };
    }

    const index = type === "h" ? r * DB_BOXES + c : r * DB_DOTS + c;
    const h = state.h.slice();
    const v = state.v.slice();
    const edges = type === "h" ? h : v;
    if (edges[index] !== null) return { ok: false, error: "That line is already drawn" };
    edges[index] = player;

    const owner = state.owner.slice();
    const scores = state.scores.slice();
    const lastClaimed: number[] = [];

    for (const [br, bc] of adjacentBoxes(type, r, c)) {
      const boxIndex = br * DB_BOXES + bc;
      if (owner[boxIndex] === null && boxIsComplete(h, v, br, bc)) {
        owner[boxIndex] = player;
        scores[player] += 1;
        lastClaimed.push(boxIndex);
      }
    }

    // Closing a box earns another turn — this is why turn order isn't a simple rotation.
    const claimed = lastClaimed.length > 0;

    return {
      ok: true,
      state: {
        h,
        v,
        owner,
        turn: claimed ? player : nextSeat(player, state.scores.length),
        scores,
        lastMove: { type, index },
        lastClaimed,
        edgesDrawn: state.edgesDrawn + 1,
      },
    };
  },

  /**
   * Three rules, in order: take a box, else play a line that gives nothing
   * away, else give away the least.
   *
   * That's most of the game. The one it doesn't play is the double-cross —
   * declining the last two boxes of a chain to keep the move — which is the
   * skill that beats it, and the reason it's left out.
   *
   * `seat` is unread: the shell only calls this for the side to move, and this
   * game hides nothing, so the turn holder is all the bot needs to know.
   */
  bot(state) {
    if (state.edgesDrawn === DB_TOTAL_EDGES) return null;

    const open = ALL_EDGES.filter((e) => (e.type === "h" ? state.h : state.v)[e.index] === null);
    if (open.length === 0) return null;

    /*
      Scan from a rotating start so ties don't always fall to the top-left
      line. Derived from the state rather than random, so a position always
      plays the same way — but the board fills evenly instead of like a
      scanline, which is what makes it read as an opponent.
    */
    const offset = state.edgesDrawn * 7;
    const rotated = open.map((_, i) => open[(i + offset) % open.length]);

    let bestSafe: Edge | null = null;
    let bestSafeSides = Infinity;
    let bestGift: Edge | null = null;
    let bestGiftCost = Infinity;

    for (const edge of rotated) {
      const boxes = adjacentBoxes(edge.type, edge.r, edge.c);
      let sides = 0;
      let closes = false;
      for (const [br, bc] of boxes) {
        const n = sidesDrawn(state.h, state.v, br, bc);
        if (n === 3) closes = true;
        sides = Math.max(sides, n);
      }
      // A box one line short: take it, and keep the turn to take the next.
      if (closes) return { type: edge.type, r: edge.r, c: edge.c };

      if (sides === 2) {
        // Drawing a third side hands the box over. Only if nothing else is left.
        const cost = boxesConceded(state, edge);
        if (cost < bestGiftCost) {
          bestGiftCost = cost;
          bestGift = edge;
        }
      } else if (sides < bestSafeSides) {
        // Safe, and the emptier its neighbours the longer it stays safe.
        bestSafeSides = sides;
        bestSafe = edge;
      }
    }

    const pick = bestSafe ?? bestGift;
    if (!pick) return null;
    return { type: pick.type, r: pick.r, c: pick.c };
  },

  result(state): GameResult {
    if (state.edgesDrawn < DB_TOTAL_EDGES) return { over: false };
    const best = Math.max(...state.scores);
    // Any tie at the top is a draw, however many seats share it.
    const leaders = state.scores.filter((s) => s === best).length;
    return { over: true, winner: leaders > 1 ? null : state.scores.indexOf(best) };
  },

  view(state) {
    return state;
  },
};
