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

export type Room = {
  code: string;
  gameId: GameId;
  /** How many seats this room holds. Fixed when the room is created. */
  seatCount: number;
  /** Index is the seat, length is `seatCount`. null means the seat is open. */
  players: (RoomPlayer | null)[];
  state: unknown;
  version: number;
  createdAt: number;
  /** Player ids who have asked for a rematch since the current game ended. */
  rematchVotes: string[];
  /** Games won, by seat, across this session. */
  wins: number[];
  draws: number;
  /** Seat that moves first next game — rotates so the advantage evens out. */
  firstSeat: Seat;
};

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

export function createRoom(code: string, gameId: GameId, seatCount = 2): Room {
  const game = getGame(gameId);
  if (!game) throw new Error(`Unknown game: ${gameId}`);
  if (!supportsSeats(game, seatCount)) {
    throw new Error(`${game.name} does not seat ${seatCount} players`);
  }
  return {
    code,
    gameId,
    seatCount,
    players: Array.from({ length: seatCount }, () => null),
    state: game.createInitial(0, 0, seatCount),
    version: 0,
    createdAt: Date.now(),
    rematchVotes: [],
    wins: Array.from({ length: seatCount }, () => 0),
    draws: 0,
    firstSeat: 0,
  };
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

  for (let seat = 0; seat < room.seatCount; seat++) {
    if (room.players[seat] == null) {
      room.players[seat] = { id: playerId, name, userId };
      return { ok: true, seat, changed: true };
    }
  }
  return { ok: false, error: "This room is full" };
}

/** Resets the board for another game, alternating who moves first. */
export function startRematch(room: Room): Room {
  const game = getGame(room.gameId);
  if (!game) throw new Error(`Unknown game: ${room.gameId}`);
  const nextFirst: Seat = (room.firstSeat + 1) % room.seatCount;
  // Matches already finished in this room. Monotonic, so engines that need
  // variety between rounds get a genuinely new value each time rather than
  // cycling through a short set.
  const gameIndex = room.wins.reduce((a, b) => a + b, 0) + room.draws;
  return {
    ...room,
    state: game.createInitial(nextFirst, gameIndex, room.seatCount),
    rematchVotes: [],
    firstSeat: nextFirst,
  };
}

/** Records the outcome of a finished game onto the session scoreboard. */
export function recordResult(room: Room, winner: Seat | null): Room {
  const wins = [...room.wins];
  let draws = room.draws;
  if (winner === null) draws += 1;
  else wins[winner] += 1;
  return { ...room, wins, draws };
}
