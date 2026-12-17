import { getGame } from "@/games/registry";
import { normalizeCode } from "@/lib/room";
import { getStore, STORE_DOWN } from "@/server/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Checks a code before we send someone to a room page for it. */
export async function GET(_request: Request, ctx: { params: Promise<{ code: string }> }) {
  const { code: raw } = await ctx.params;
  const code = normalizeCode(raw ?? "");
  if (!code) return Response.json({ error: "Invalid code" }, { status: 400 });

  let room;
  try {
    room = await getStore().get(code);
  } catch (err) {
    console.error("[rooms] store unavailable", err);
    return Response.json(STORE_DOWN, { status: 503 });
  }
  if (!room) return Response.json({ error: "No room with that code" }, { status: 404 });

  const game = room.gameId === null ? undefined : getGame(room.gameId);
  const seatsTaken = room.players.filter((p) => p !== null).length;

  return Response.json({
    code: room.code,
    gameId: room.gameId,
    gameName: game?.name ?? null,
    seatsTaken,
    full: seatsTaken >= room.capacity,
  });
}
