import { getGame, type GameId } from "@/games/registry";
import type { PlayerIndex } from "@/games/types";

export type Seat = PlayerIndex;

export type RoomPlayer = {
  id: string;
  name: string;
};

export type Room = {
  code: string;
  gameId: GameId;
  /** Index is the seat. null means the seat is open. */
  players: [RoomPlayer | null, RoomPlayer | null];
  state: unknown;
  version: number;
  createdAt: number;
  /** Player ids who have asked for a rematch since the current game ended. */
  rematchVotes: string[];
  /** Games won, by seat, across this session. */
  wins: [number, number];
  draws: number;
  /** Seat that moves first next game — alternates so the advantage evens out. */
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

export function createRoom(code: string, gameId: GameId): Room {
  const game = getGame(gameId);
  if (!game) throw new Error(`Unknown game: ${gameId}`);
  return {
    code,
    gameId,
    players: [null, null],
    state: game.createInitial(0),
    version: 0,
    createdAt: Date.now(),
    rematchVotes: [],
    wins: [0, 0],
    draws: 0,
    firstSeat: 0,
  };
}

export function seatOf(room: Room, playerId: string): Seat | null {
  if (room.players[0]?.id === playerId) return 0;
  if (room.players[1]?.id === playerId) return 1;
  return null;
}

/**
 * Seats a player. Idempotent: reconnecting with a known id returns the same seat,
 * which is what makes refreshes and dropped connections recoverable.
 */
export function seatPlayer(
  room: Room,
  playerId: string,
  name: string
): { ok: true; seat: Seat; changed: boolean } | { ok: false; error: string } {
  const existing = seatOf(room, playerId);
  if (existing !== null) {
    const player = room.players[existing]!;
    if (player.name !== name && name) {
      room.players[existing] = { ...player, name };
      return { ok: true, seat: existing, changed: true };
    }
    return { ok: true, seat: existing, changed: false };
  }

  for (const seat of [0, 1] as Seat[]) {
    if (room.players[seat] === null) {
      room.players[seat] = { id: playerId, name };
      return { ok: true, seat, changed: true };
    }
  }
  return { ok: false, error: "This room is full" };
}

/** Resets the board for another game, alternating who moves first. */
export function startRematch(room: Room): Room {
  const game = getGame(room.gameId);
  if (!game) throw new Error(`Unknown game: ${room.gameId}`);
  const nextFirst: Seat = room.firstSeat === 0 ? 1 : 0;
  return {
    ...room,
    state: game.createInitial(nextFirst),
    rematchVotes: [],
    firstSeat: nextFirst,
  };
}

/** Records the outcome of a finished game onto the session scoreboard. */
export function recordResult(room: Room, winner: Seat | null): Room {
  const wins: [number, number] = [room.wins[0], room.wins[1]];
  let draws = room.draws;
  if (winner === null) draws += 1;
  else wins[winner] += 1;
  return { ...room, wins, draws };
}
