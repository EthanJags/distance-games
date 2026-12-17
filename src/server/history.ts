import type { Seat } from "@/games/types";
import type { Room } from "@/lib/room";
import { getPool, hasDatabase } from "./db";

/**
 * Per-account game history.
 *
 * One row per signed-in player per finished game, so a single game between two
 * signed-in people writes two rows — each is that person's own record and can
 * be read without joining across accounts.
 *
 * Nothing in here is allowed to break a game. Every write is best-effort and
 * swallowed on failure: losing a history row is a far better outcome than a
 * move that appears to hang because Postgres was slow.
 */

export type Outcome = "win" | "loss" | "draw";

export type HistoryRow = {
  id: string;
  gameId: string;
  gameName: string;
  roomCode: string;
  outcome: Outcome;
  opponentName: string | null;
  finishedAt: string;
};

export type HistorySummary = {
  played: number;
  wins: number;
  losses: number;
  draws: number;
};

const DDL = `
  create table if not exists game_result (
    id            bigserial primary key,
    user_id       text not null references "user"(id) on delete cascade,
    room_code     text not null,
    game_id       text not null,
    game_number   integer not null,
    seat          smallint not null,
    outcome       text not null check (outcome in ('win','loss','draw')),
    opponent_name text,
    finished_at   timestamptz not null default now()
  );

  create index if not exists game_result_user_idx
    on game_result (user_id, finished_at desc);

  -- A room plays a numbered series of games. This is what makes recording
  -- idempotent: a retried write for the same game in the same room is a
  -- no-op rather than a duplicate row.
  create unique index if not exists game_result_unique_idx
    on game_result (user_id, room_code, game_number);
`;

let ensured: Promise<void> | null = null;

/** Creates the table on first use. Cached so it costs one round trip per process. */
function ensureSchema(): Promise<void> {
  if (!ensured) {
    ensured = getPool()
      .query(DDL)
      .then(() => undefined)
      .catch((err) => {
        // Reset so a transient failure doesn't poison every later call.
        ensured = null;
        throw err;
      });
  }
  return ensured;
}

function outcomeFor(seat: Seat, winner: Seat | null): Outcome {
  if (winner === null) return "draw";
  return winner === seat ? "win" : "loss";
}

/**
 * Writes one row per signed-in seat for a game that just ended.
 *
 * `room.wins` and `room.draws` have already been updated by `recordResult`, so
 * their total is this game's index within the room's series — a stable,
 * server-derived number that makes the write idempotent under retry.
 */
export async function recordGameResult(room: Room, winner: Seat | null): Promise<void> {
  if (!hasDatabase()) return;

  if (room.gameId === null) return;
  const gameId = room.gameId;
  const gameNumber = room.wins.reduce((a, b) => a + b, 0) + room.draws;
  const seats = Array.from({ length: room.seatCount }, (_, seat) => seat);
  const rows = seats
    .map((seat) => {
      const player = room.players[seat];
      if (!player?.userId) return null;
      // One name for the column: the other player in a duel, everyone else
      // joined up at a bigger table.
      const others = seats.filter((s) => s !== seat).map((s) => room.players[s]?.name);
      const opponentName = others.filter(Boolean).join(", ") || null;
      return {
        userId: player.userId,
        seat,
        outcome: outcomeFor(seat, winner),
        opponentName,
      };
    })
    .filter((r) => r !== null);

  if (rows.length === 0) return;

  try {
    await ensureSchema();
    const pool = getPool();
    await Promise.all(
      rows.map((row) =>
        pool.query(
          `insert into game_result
             (user_id, room_code, game_id, game_number, seat, outcome, opponent_name)
           values ($1, $2, $3, $4, $5, $6, $7)
           on conflict (user_id, room_code, game_number) do nothing`,
          [row.userId, room.code, gameId, gameNumber, row.seat, row.outcome, row.opponentName]
        )
      )
    );
  } catch (err) {
    console.error("[history] failed to record result", (err as Error).message);
  }
}

/** A user's recent games, newest first, plus their overall record. */
export async function getHistory(
  userId: string,
  limit = 25
): Promise<{ summary: HistorySummary; games: HistoryRow[] }> {
  const empty = { summary: { played: 0, wins: 0, losses: 0, draws: 0 }, games: [] };
  if (!hasDatabase()) return empty;

  try {
    await ensureSchema();
    const pool = getPool();

    const [games, summary] = await Promise.all([
      pool.query(
        `select id, game_id, room_code, outcome, opponent_name, finished_at
           from game_result
          where user_id = $1
          order by finished_at desc, id desc
          limit $2`,
        [userId, limit]
      ),
      pool.query(
        `select
           count(*)::int                                          as played,
           count(*) filter (where outcome = 'win')::int           as wins,
           count(*) filter (where outcome = 'loss')::int          as losses,
           count(*) filter (where outcome = 'draw')::int          as draws
         from game_result
        where user_id = $1`,
        [userId]
      ),
    ]);

    return {
      summary: summary.rows[0] ?? empty.summary,
      games: games.rows.map((r) => ({
        id: String(r.id),
        gameId: r.game_id as string,
        // Filled in by the caller, which has the registry loaded.
        gameName: r.game_id as string,
        roomCode: r.room_code as string,
        outcome: r.outcome as Outcome,
        opponentName: (r.opponent_name as string | null) ?? null,
        finishedAt: (r.finished_at as Date).toISOString(),
      })),
    };
  } catch (err) {
    console.error("[history] failed to read history", (err as Error).message);
    return empty;
  }
}
