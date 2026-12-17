import { getGame, type GameId } from "@/games/registry";
import { supportsSeats, type PlayerIndex } from "@/games/types";

export type Seat = PlayerIndex;

export type RoomPlayer = {
  id: string;
  name: string;
  /**
   * The signed-in account behind this seat, or null when playing anonymously.
   *
   * Always resolved server-side from the session cookie on the WebSocket
   * upgrade — never taken from a client message, since a client can claim to be
   * anyone. Only seats with a userId get a history row.
   */
  userId?: string | null;
};

/**
 * A session: a group of up to `capacity` people who play a series of games
 * together from one link.
 *
 * The room is not tied to a game. While `gameId` is null the players are
 * choosing; once someone picks, the game is dealt to everyone seated at that
 * moment, and when it ends they can play it again or go back to choosing. The
 * scoreboard belongs to the session, so it carries across games.
 *
 * Seats are session seats, filled from 0 and never left gaps in. A game is
 * always played by seats `0 .. seatCount-1`, so a game seat and a session seat
 * are the same number and `wins` can be indexed by either.
 */
export type Room = {
  code: string;
  /** The game being played, or null while the session is choosing. */
  gameId: GameId | null;
  /**
   * A game to start by itself once `seats` people are here. This is what a
   * card on the landing page does: it opens a session with that game queued,
   * so sending the link still drops your friend straight into it.
   */
  queued: { gameId: GameId; seats: number } | null;
  /** Most people the session holds. Fixed when it is created. */
  capacity: number;
  /** Players in the current game: seats `0 .. seatCount-1`. 0 while choosing. */
  seatCount: number;
  /** Index is the session seat, length is `capacity`. null means the seat is open. */
  players: (RoomPlayer | null)[];
  /** The current game's state, or null while choosing. */
  state: unknown;
  version: number;
  createdAt: number;
  /** Player ids who have asked to play the same game again since it ended. */
  rematchVotes: string[];
  /** Games won, by session seat, across the whole session. */
  wins: number[];
  draws: number;
  /** Seat that moved first in the current or most recent game. */
  firstSeat: Seat;
};

/** The largest table any game sets. */
export const SESSION_CAPACITY = 4;

const CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"; // no O/0/I/1/L
export const CODE_LENGTH = 6;

export function generateCode(): string {
  const bytes = new Uint8Array(CODE_LENGTH);
  crypto.getRandomValues(bytes);
  let out = "";
  for (let i = 0; i < CODE_LENGTH; i++) {
    out += CODE_ALPHABET[bytes[i] % CODE_ALPHABET.length];
  }
  return out;
}

export function normalizeCode(input: string): string {
  return input.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, CODE_LENGTH);
}

/**
 * Opens a session. With `queued` it starts that game by itself as soon as
 * enough people have arrived; without, the players choose once they are in.
 */
export function createRoom(
  code: string,
  queued: { gameId: GameId; seats: number } | null = null
): Room {
  if (queued) {
    const game = getGame(queued.gameId);
    if (!game) throw new Error(`Unknown game: ${queued.gameId}`);
    if (!supportsSeats(game, queued.seats)) {
      throw new Error(`${game.name} does not seat ${queued.seats} players`);
    }
  }
  return {
    code,
    gameId: null,
    queued,
    capacity: SESSION_CAPACITY,
    seatCount: 0,
    players: Array.from({ length: SESSION_CAPACITY }, () => null),
    state: null,
    version: 0,
    createdAt: Date.now(),
    rematchVotes: [],
    wins: Array.from({ length: SESSION_CAPACITY }, () => 0),
    draws: 0,
    // Seat 0 moves first in the first game, because `startGame` advances this.
    firstSeat: -1,
  };
}

/**
 * Rooms written before sessions existed were one game for a fixed number of
 * seats. They read as a session already in that game, with no room to grow.
 */
export function upgradeRoom(room: Room): Room {
  if (typeof room.capacity === "number") return room;
  return { ...room, capacity: room.seatCount, queued: null, firstSeat: room.firstSeat ?? 0 };
}

/** How many seats are taken. Seats fill from 0, so this is also the next free one. */
export function seatedCount(room: Room): number {
  return room.players.filter((p) => p !== null).length;
}

/** True when a seat is playing the current game, rather than waiting for the next. */
export function inGame(room: Room, seat: Seat): boolean {
  return room.gameId !== null && seat < room.seatCount;
}

export function seatOf(room: Room, playerId: string): Seat | null {
  const seat = room.players.findIndex((p) => p?.id === playerId);
  return seat === -1 ? null : seat;
}

/**
 * Seats a player. Idempotent: reconnecting with a known id returns the same seat,
 * which is what makes refreshes and dropped connections recoverable.
 */
export function seatPlayer(
  room: Room,
  playerId: string,
  name: string,
  userId: string | null = null
): { ok: true; seat: Seat; changed: boolean } | { ok: false; error: string } {
  const existing = seatOf(room, playerId);
  if (existing !== null) {
    const player = room.players[existing]!;
    // A reconnect can carry a newer name, or an account the player signed into
    // since they first sat down. Take both; never clear a userId we already
    // have, so a mid-series sign-out doesn't orphan the games already played.
    const nextName = name || player.name;
    const nextUserId = userId ?? player.userId ?? null;
    if (nextName !== player.name || nextUserId !== (player.userId ?? null)) {
      room.players[existing] = { ...player, name: nextName, userId: nextUserId };
      return { ok: true, seat: existing, changed: true };
    }
    return { ok: true, seat: existing, changed: false };
  }

  for (let seat = 0; seat < room.capacity; seat++) {
    if (room.players[seat] == null) {
      room.players[seat] = { id: playerId, name, userId };
      return { ok: true, seat, changed: true };
    }
  }
  return { ok: false, error: "This session is full" };
}

/**
 * Deals a game to everyone seated, and rotates who moves first.
 *
 * `present` lists the player ids connected right now. Anyone seated but gone is
 * dropped from the session first — otherwise one closed tab would hold a chair
 * forever and every game after it would wait on someone who is not coming
 * back. Their score goes with them; if they return they sit down fresh.
 *
 * Fails, changing nothing, when the game cannot seat that many.
 */
export function startGame(
  room: Room,
  gameId: GameId,
  present: ReadonlySet<string>
): { ok: true; room: Room } | { ok: false; error: string } {
  const game = getGame(gameId);
  if (!game) return { ok: false, error: "Unknown game" };

  const keep = room.players
    .map((player, seat) => ({ player, seat }))
    .filter((e): e is { player: RoomPlayer; seat: Seat } => e.player !== null && present.has(e.player.id));
  const count = keep.length;

  if (count < 2) return { ok: false, error: "Wait for someone to join first" };
  if (!supportsSeats(game, count)) {
    const fits = (game.seats ?? [2]).join(" or ");
    return { ok: false, error: `${game.name} is for ${fits} players — there are ${count} of you` };
  }

  const players: (RoomPlayer | null)[] = Array.from({ length: room.capacity }, () => null);
  const wins = Array.from({ length: room.capacity }, () => 0);
  keep.forEach((e, i) => {
    players[i] = e.player;
    wins[i] = room.wins[e.seat] ?? 0;
  });

  const firstSeat: Seat = (room.firstSeat + 1 + count) % count;
  // Games already finished in this session. Monotonic, so engines that need
  // variety between rounds get a genuinely new value each time.
  const gameIndex = room.wins.reduce((a, b) => a + b, 0) + room.draws;

  return {
    ok: true,
    room: {
      ...room,
      gameId,
      queued: null,
      seatCount: count,
      players,
      wins,
      state: game.createInitial(firstSeat, gameIndex, count),
      rematchVotes: [],
      firstSeat,
    },
  };
}

/** Puts the session back to choosing. The scoreboard stays. */
export function backToChoosing(room: Room): Room {
  return { ...room, gameId: null, queued: null, seatCount: 0, state: null, rematchVotes: [] };
}

/** Records the outcome of a finished game onto the session scoreboard. */
export function recordResult(room: Room, winner: Seat | null): Room {
  const wins = [...room.wins];
  let draws = room.draws;
  if (winner === null) draws += 1;
  else wins[winner] += 1;
  return { ...room, wins, draws };
}
