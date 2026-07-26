import { getGame } from "@/games/registry";
import { createRoom, generateCode } from "@/lib/room";
import { getStore } from "@/server/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Creates a room and returns its share code. */
export async function POST(request: Request) {
  let gameId: string;
  try {
    const body = (await request.json()) as { gameId?: unknown };
    gameId = String(body.gameId ?? "");
  } catch {
    return Response.json({ error: "Invalid request body" }, { status: 400 });
  }

  if (!getGame(gameId)) {
    return Response.json({ error: "Unknown game" }, { status: 400 });
  }

  const store = getStore();

  // Codes are short enough to be read aloud, so collisions are possible.
  for (let attempt = 0; attempt < 8; attempt++) {
    const code = generateCode();
    if (await store.get(code)) continue;
    await store.create(createRoom(code, gameId));
    return Response.json({ code });
  }

  return Response.json({ error: "Could not allocate a room code" }, { status: 503 });
}
