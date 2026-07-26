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
 *
 * Listeners are attached immediately and anything that arrives before the
 * session registers its own handlers is buffered and replayed. This matters:
 * the dev server resolves the player's account from the session cookie before
 * calling `handleConnection`, and a client sends `join` the instant the socket
 * opens — without the buffer that join would land in the gap and be dropped,
 * leaving the player seated nowhere.
 */
export function adaptWebSocket(ws: WebSocket): SocketLike {
  const pending: string[] = [];
  let messageHandler: ((data: string) => void) | null = null;
  let closeHandler: (() => void) | null = null;
  let closedEarly = false;

  ws.on("message", (raw: RawData) => {
    const text = toText(raw);
    if (messageHandler) messageHandler(text);
    else pending.push(text);
  });

  const onGone = () => {
    if (closeHandler) closeHandler();
    else closedEarly = true;
  };
  // The session's own `closed` flag guards against this firing twice.
  ws.on("close", onGone);
  ws.on("error", onGone);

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
      messageHandler = handler;
      for (const message of pending.splice(0)) handler(message);
    },
    onClose(handler) {
      closeHandler = handler;
      if (closedEarly) handler();
    },
  };
}
