import { getGame } from "@/games/registry";
import { userFromHeaders } from "@/server/auth";
import { getHistory } from "@/server/history";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** The signed-in player's own record. Never accepts a user id from the caller. */
export async function GET(request: Request) {
  const user = await userFromHeaders(request.headers);
  if (!user) return Response.json({ error: "Not signed in" }, { status: 401 });

  const { summary, games } = await getHistory(user.id);

  return Response.json({
    user: { name: user.name, email: user.email },
    summary,
    // The registry lives here, not in the query layer, so a game that has since
    // been unregistered still renders as something rather than blank.
    games: games.map((g) => ({ ...g, gameName: getGame(g.gameId)?.name ?? g.gameId })),
  });
}
