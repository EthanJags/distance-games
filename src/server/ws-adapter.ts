import type { RawData, WebSocket } from "ws";
import type { SocketLike } from "./session";

function toText(raw: RawData): string {
  if (typeof raw === "string") return raw;
  if (Array.isArray(raw)) return Buffer.concat(raw).toString("utf8");
  if (Buffer.isBuffer(raw)) return raw.toString("utf8");
  return Buffer.from(raw as ArrayBuffer).toString("utf8");
}

/**
 * Adapts a `ws` socket to SocketLike. Both Vercel's
 * `experimental_upgradeWebSocket` and the local dev server hand back a `ws`
 * WebSocket, so the session logic is identical in both environments.
 */
export function adaptWebSocket(ws: WebSocket): SocketLike {
  return {
    send(data: string) {
      if (ws.readyState === ws.OPEN) ws.send(data);
    },
    close() {
      try {
        ws.close();
      } catch {
        // already gone
      }
    },
    onMessage(handler) {
      ws.on("message", (raw: RawData) => handler(toText(raw)));
    },
    onClose(handler) {
      // `closed` inside the session guards against this firing twice.
      ws.on("close", handler);
      ws.on("error", handler);
    },
  };
}
