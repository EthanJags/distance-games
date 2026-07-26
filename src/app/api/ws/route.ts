import { experimental_upgradeWebSocket } from "@vercel/functions";
import type { WebSocket } from "ws";
import { userFromHeaders } from "@/server/auth";
import { handleConnection } from "@/server/session";
import { adaptWebSocket } from "@/server/ws-adapter";

// WebSockets require the Node.js runtime on Fluid Compute (the default).
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
/**
 * Connections are cut when the invocation hits its ceiling, so we take the
 * maximum and let the client reconnect with backoff. Game state lives in Redis,
 * so a reconnect loses nothing.
 */
export const maxDuration = 300;

export async function GET(request: Request) {
  try {
    // Resolved from the cookie on the upgrade, before the socket exists. This
    // is the only place a seat's account identity comes from — the client is
    // never asked who it is.
    const user = await userFromHeaders(request.headers);

    return await experimental_upgradeWebSocket((ws: WebSocket) => {
      handleConnection(adaptWebSocket(ws), { userId: user?.id ?? null });
    });
  } catch (err) {
    console.error("[ws] upgrade failed", err);
    return new Response("WebSocket upgrade failed", { status: 500 });
  }
}
