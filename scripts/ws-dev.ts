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

wss.on("connection", (ws) => {
  handleConnection(adaptWebSocket(ws));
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
