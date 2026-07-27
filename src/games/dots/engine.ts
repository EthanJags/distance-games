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
