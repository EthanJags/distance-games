import type { GameDef, GameResult, PlayerIndex, RealtimeGameDef } from "./types";

/**
 * Server-side bookkeeping for a realtime game.
 *
 * The match itself is played peer-to-peer, so the server never sees a single
 * frame of it. But rooms, the scoreboard, rematch voting, and match history are
 * all built on the turn-based `GameDef` contract — so every realtime game also
 * registers this trivial state machine, whose only job is to record who won.
 *
 * That keeps `session.ts`, `store.ts`, and `history.ts` completely unaware that
 * realtime games exist.
 */

export type RealtimeRecord = {
  over: boolean;
  winner: PlayerIndex | null;
  /** Bumped on each rematch so peers know to build a fresh world. */
  round: number;
  /** Seed the host uses to build the world, so a rematch isn't a replay. */
  seed: number;
  /** Seats in this match, so a reported winner can be checked against it. */
  players: number;
};

export type RealtimeMove = { type: "result"; winner: PlayerIndex | null };

/** Seat 0 hosts, so seat 0 is the only seat allowed to report an outcome. */
export const HOST_SEAT: PlayerIndex = 0;

export function realtimeServerGame(
  def: RealtimeGameDef
): GameDef<RealtimeRecord, RealtimeMove, RealtimeRecord> {
  return {
    id: def.id,
    name: def.name,
    tagline: def.tagline,
    blurb: def.blurb,
    estMinutes: def.estMinutes,
    // Carried through, or the landing page would offer every realtime game as
    // two-player only: the shelf reads this wrapper, never the engine behind it.
    seats: def.seats,
    // Forwarded for the same reason as `seats`: the shelf reads this wrapper,
    // never the engine behind it, and the two bot signatures are not the same
    // shape so the method itself cannot simply be copied across.
    solo: typeof def.bot === "function",

    createInitial(firstPlayer, gameIndex, playerCount): RealtimeRecord {
      // Derived, never random: `createInitial` must be pure, and both peers
      // have to build byte-identical starting worlds from this number.
      const round = gameIndex ?? 0;
      return {
        over: false,
        winner: null,
        round,
        seed: (round * 2654435761 + firstPlayer * 40503 + 1) >>> 0,
        players: playerCount ?? 2,
      };
    },

    // Realtime games have no turns at all — both players act continuously.
    currentPlayer() {
      return null;
    },

    applyMove(state, player, move) {
      if (player !== HOST_SEAT) {
        return { ok: false, error: "Only the host reports the result" };
      }
      if (state.over) return { ok: false, error: "Match is already over" };
      if (!move || move.type !== "result") return { ok: false, error: "Unknown move" };
      const winner = move.winner;
      // Any seat in the match can win, not only the first two: three- and
      // four-player matches reported seats 2 and 3 and had them refused.
      const seats = state.players ?? 2;
      if (winner !== null && !(Number.isInteger(winner) && winner >= 0 && winner < seats)) {
        return { ok: false, error: "Invalid winner" };
      }
      return { ok: true, state: { ...state, over: true, winner } };
    },

    result(state): GameResult {
      return state.over ? { over: true, winner: state.winner } : { over: false };
    },

    // Nothing is hidden: the peers already share the whole world between them.
    view(state) {
      return state;
    },
  };
}
