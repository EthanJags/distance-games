import { getGame } from "@/games/registry";
import { supportsSeats } from "@/games/types";
import { createRoom, generateCode } from "@/lib/room";
import { getStore, STORE_DOWN } from "@/server/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Creates a room and returns its share code. */
export async function POST(request: Request) {
  let gameId: string;
  let seatCount: number;
  try {
    const body = (await request.json()) as { gameId?: unknown; seats?: unknown };
    gameId = String(body.gameId ?? "");
    // Absent means the two-player default, so older clients keep working.
    seatCount = body.seats === undefined ? 2 : Number(body.seats);
  } catch {
    return Response.json({ error: "Invalid request body" }, { status: 400 });
  }

  const game = getGame(gameId);
  if (!game) {
    return Response.json({ error: "Unknown game" }, { status: 400 });
  }

  // Checked here rather than trusted from the client: the seat count fixes the
  // room's shape for its whole life, and a bad one would seat players in a game
  // that cannot deal them in.
  if (!Number.isInteger(seatCount) || !supportsSeats(game, seatCount)) {
    return Response.json(
      { error: `${game.name} cannot be played by ${seatCount}` },
      { status: 400 }
    );
  }

  const store = getStore();

  try {
    // Codes are short enough to be read aloud, so collisions are possible.
    for (let attempt = 0; attempt < 8; attempt++) {
      const code = generateCode();
      if (await store.get(code)) continue;
      await store.create(createRoom(code, gameId, seatCount));
      return Response.json({ code });
    }
  } catch (err) {
    // Without this the client gets an empty 500 it cannot parse, and the card
    // just stops saying "Starting…" with no word on why.
    console.error("[rooms] store unavailable", err);
    return Response.json(STORE_DOWN, { status: 503 });
  }

  return Response.json({ error: "Could not allocate a room code" }, { status: 503 });
}
