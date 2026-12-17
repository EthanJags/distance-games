import { getGame } from "@/games/registry";
import { supportsSeats } from "@/games/types";
import { createRoom, generateCode } from "@/lib/room";
import { getStore, STORE_DOWN } from "@/server/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Opens a session and returns its share code.
 *
 * With no body, or no `gameId`, the session opens with nothing chosen and the
 * players pick once they are in. With a `gameId` it opens with that game
 * queued, to start by itself once `seats` people (default 2) have arrived.
 */
export async function POST(request: Request) {
  let queued: { gameId: string; seats: number } | null = null;
  try {
    const text = await request.text();
    const body = (text ? JSON.parse(text) : {}) as { gameId?: unknown; seats?: unknown };
    if (body.gameId !== undefined && body.gameId !== null && body.gameId !== "") {
      queued = {
        gameId: String(body.gameId),
        // Absent means the two-player default, so older clients keep working.
        seats: body.seats === undefined ? 2 : Number(body.seats),
      };
    }
  } catch {
    return Response.json({ error: "Invalid request body" }, { status: 400 });
  }

  if (queued) {
    const game = getGame(queued.gameId);
    if (!game) return Response.json({ error: "Unknown game" }, { status: 400 });
    // Checked here rather than trusted from the client: a queued game that
    // cannot seat that many would wait forever.
    if (!Number.isInteger(queued.seats) || !supportsSeats(game, queued.seats)) {
      return Response.json(
        { error: `${game.name} cannot be played by ${queued.seats}` },
        { status: 400 }
      );
    }
  }

  const store = getStore();

  try {
    // Codes are short enough to be read aloud, so collisions are possible.
    for (let attempt = 0; attempt < 8; attempt++) {
      const code = generateCode();
      if (await store.get(code)) continue;
      await store.create(createRoom(code, queued));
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
