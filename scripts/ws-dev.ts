/**
 * Local-only WebSocket server.
 *
 * On Vercel the socket is served by `src/app/api/ws/route.ts` via
 * `experimental_upgradeWebSocket`, which needs the Vercel runtime context and
 * throws under `next dev`. This process stands in for that during local
 * development and runs the exact same `handleConnection` logic, so what you
 * test locally is what ships.
 */
import http from "node:http";
import { WebSocketServer } from "ws";
import { headersFromNode, userFromHeaders } from "../src/server/auth";
import { handleConnection } from "../src/server/session";
import { adaptWebSocket } from "../src/server/ws-adapter";

const port = Number(process.env.WS_PORT ?? 3001);

const server = http.createServer((req, res) => {
  if (req.url === "/health") {
    res.writeHead(200, { "content-type": "text/plain" });
    res.end("ok");
    return;
  }
  res.writeHead(426, { "content-type": "text/plain" });
  res.end("This endpoint speaks WebSocket");
});

const wss = new WebSocketServer({ server, path: "/api/ws" });

/*
  The upgrade request carries the session cookie: cookies are scoped by host,
  not port, so the cookie the app set on :3000 reaches this server on :3001.
  Identity is resolved here and handed to the session, exactly as the Vercel
  route does — the client is never asked who it is.
*/
wss.on("connection", (ws, req) => {
  /*
    Adapt synchronously, before any await. The adapter starts buffering the
    moment it attaches its listeners, and the client sends `join` as soon as the
    socket opens — so resolving the session first would leave that join with no
    listener at all, and `ws` would drop it. The symptom is precise and easy to
    misread: anonymous players connect fine (nothing to await) while signed-in
    players hang forever waiting for a snapshot.

    The Vercel route doesn't have this hazard because it resolves the session
    before the upgrade, when no socket exists yet to receive anything.
  */
  const socket = adaptWebSocket(ws);

  void (async () => {
    let userId: string | null = null;
    try {
      const user = await userFromHeaders(headersFromNode(req.headers));
      userId = user?.id ?? null;
    } catch {
      // No database or no session — play on anonymously.
    }
    handleConnection(socket, { userId });
  })();
});

server.listen(port, () => {
  console.log(`[ws-dev] listening on ws://localhost:${port}/api/ws`);
});

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    wss.close();
    server.close(() => process.exit(0));
  });
}
