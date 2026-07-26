import { getGame } from "@/games/registry";
import type { GameDef, Seat } from "@/games/types";
import {
  normalizeCode,
  recordResult,
  seatOf,
  seatPlayer,
  startRematch,
  type Room,
} from "@/lib/room";
import { recordGameResult } from "./history";
import {
  parseClientMessage,
  type RoomSnapshot,
  type ServerMessage,
  type SignalEnvelope,
} from "./protocol";
import { getStore } from "./store";

/**
 * Who is driving this socket, resolved from the session cookie on the upgrade
 * request. Absent for anonymous players, which is the common case.
 */
export type ConnectionContext = { userId: string | null };

/**
 * Minimal socket surface so this logic runs unchanged on Vercel's
 * `experimental_upgradeWebSocket` and on a plain `ws` server in local dev.
 */
export interface SocketLike {
  send(data: string): void;
  close(): void;
  onMessage(handler: (data: string) => void): void;
  onClose(handler: () => void): void;
}

/** How often we re-check presence to notice a peer whose TTL lapsed after a crash. */
const PRESENCE_POLL_MS = 5000;

const MAX_NAME_LENGTH = 20;

function cleanName(input: unknown): string {
  const name = typeof input === "string" ? input.trim().replace(/\s+/g, " ") : "";
  return (name || "Player").slice(0, MAX_NAME_LENGTH);
}

async function buildSnapshot(room: Room, seat: Seat): Promise<RoomSnapshot> {
  const game = getGame(room.gameId) as GameDef | undefined;
  if (!game) throw new Error(`Unknown game ${room.gameId}`);

  const store = getStore();
  const ids = [room.players[0]?.id ?? "", room.players[1]?.id ?? ""];
  const flags = await store.presence(
    room.code,
    ids.map((id) => id || "__none__")
  );

  return {
    code: room.code,
    gameId: room.gameId,
    gameName: game.name,
    seat,
    players: room.players,
    presence: [
      room.players[0] !== null && flags[0] === true,
      room.players[1] !== null && flags[1] === true,
    ],
    view: game.view(room.state, seat),
    isMyTurn: game.currentPlayer(room.state) === seat,
    turnSeat: game.currentPlayer(room.state),
    result: game.result(room.state),
    status: game.statusFor ? (game.statusFor(room.state, seat) ?? null) : null,
    wins: room.wins,
    draws: room.draws,
    rematchVotes: room.rematchVotes,
    version: room.version,
  };
}

/**
 * Drives one player's connection for its whole lifetime. All authority lives
 * here and in the game engines; the browser is treated as hostile.
 */
export function handleConnection(
  socket: SocketLike,
  context: ConnectionContext = { userId: null }
): void {
  const store = getStore();

  let code: string | null = null;
  let playerId: string | null = null;
  let seat: Seat | null = null;
  let unsubscribe: (() => void) | null = null;
  let unsubscribeSignal: (() => void) | null = null;
  let presenceTimer: ReturnType<typeof setInterval> | null = null;
  let closed = false;
  /** Guards against overlapping pushes racing each other onto the wire. */
  let pushing: Promise<void> = Promise.resolve();
  let lastPresenceSignature = "";

  function send(message: ServerMessage) {
    if (closed) return;
    try {
      socket.send(JSON.stringify(message));
    } catch {
      // Socket died between our check and the write; cleanup runs on close.
    }
  }

  function pushSnapshot(): Promise<void> {
    pushing = pushing.then(async () => {
      if (closed || !code || seat === null) return;
      try {
        const room = await store.get(code);
        if (!room) {
          send({ t: "error", message: "That room no longer exists", fatal: true });
          return;
        }
        if (!getGame(room.gameId)) {
          // This instance doesn't know that game — an old build still serving
          // sockets during a rollout, most likely. Say so: swallowing it leaves
          // the client on "Connecting…" forever with no way to find out why.
          send({
            t: "error",
            message: "This server doesn't know that game — try reloading",
            fatal: true,
          });
          return;
        }
        const snapshot = await buildSnapshot(room, seat);
        lastPresenceSignature = snapshot.presence.join(",");
        send({ t: "snapshot", room: snapshot });
      } catch (err) {
        console.error("[session] snapshot failed", err);
        send({ t: "error", message: "Could not load this room" });
      }
    });
    return pushing;
  }

  async function handleJoin(rawCode: string, rawPlayerId: string, rawName: string) {
    if (code) return; // already joined; ignore duplicates

    const normalized = normalizeCode(String(rawCode ?? ""));
    const id = String(rawPlayerId ?? "").slice(0, 64);
    if (!normalized || !id) {
      send({ t: "error", message: "Invalid join request", fatal: true });
      return;
    }

    const name = cleanName(rawName);
    const seated = await store.mutate(normalized, (room) => {
      const result = seatPlayer(room, id, name, context.userId);
      if (!result.ok) return { ok: false, error: result.error };
      return { ok: true, room };
    });

    if (!seated.ok) {
      send({ t: "error", message: seated.error, fatal: true });
      socket.close();
      return;
    }

    const assigned = seatOf(seated.room, id);
    if (assigned === null) {
      send({ t: "error", message: "Could not seat you in that room", fatal: true });
      socket.close();
      return;
    }

    code = normalized;
    playerId = id;
    seat = assigned;

    await store.touchPresence(code, playerId);
    unsubscribe = await store.subscribe(code, () => {
      void pushSnapshot();
    });

    // Signals are broadcast to the room, so drop the echo of our own.
    unsubscribeSignal = await store.subscribeSignal(code, (envelope) => {
      const { from, data } = (envelope ?? {}) as Partial<SignalEnvelope>;
      if (from === undefined || from === seat) return;
      send({ t: "signal", from, data });
    });

    // Tell the opponent we're here, then render our own view.
    await store.publish(code);
    await pushSnapshot();

    // Catches a peer that vanished without a clean close (crash, lost network).
    presenceTimer = setInterval(() => {
      void (async () => {
        if (closed || !code || seat === null) return;
        try {
          const room = await store.get(code);
          if (!room) return;
          const snapshot = await buildSnapshot(room, seat);
          const signature = snapshot.presence.join(",");
          if (signature !== lastPresenceSignature) {
            lastPresenceSignature = signature;
            send({ t: "snapshot", room: snapshot });
          }
        } catch {
          // Transient store error; the next tick will retry.
        }
      })();
    }, PRESENCE_POLL_MS);
  }

  async function handleMove(move: unknown) {
    if (!code || seat === null) {
      send({ t: "error", message: "Join a room first" });
      return;
    }
    const mySeat = seat;

    /**
     * Set on every attempt of the mutate below. `mutate` may retry on a
     * concurrent write, and only the last attempt is the one that commits — so
     * after a successful mutate this holds the committed attempt's value.
     */
    let endedWith: { winner: Seat | null } | null = null;

    const outcome = await store.mutate(code, (room) => {
      const game = getGame(room.gameId) as GameDef | undefined;
      if (!game) return { ok: false, error: "Unknown game" };

      const wasOver = game.result(room.state).over;
      const applied = game.applyMove(room.state, mySeat, move);
      if (!applied.ok) return { ok: false, error: applied.error };

      let next: Room = { ...room, state: applied.state };

      // Record the scoreboard exactly once, on the transition into "over".
      const after = game.result(applied.state);
      endedWith = null;
      if (!wasOver && after.over) {
        next = recordResult(next, after.winner);
        next.rematchVotes = [];
        endedWith = { winner: after.winner };
      }
      return { ok: true, room: next };
    });

    if (!outcome.ok) {
      send({ t: "error", message: outcome.error });
      // Re-sync so a client that drifted out of step snaps back to the truth.
      await pushSnapshot();
      return;
    }

    await store.publish(code);

    // Persist to account history last, and never in the move's critical path:
    // the board is already updated and published by this point, so a slow or
    // dead database costs a history row and nothing else.
    const ended = endedWith as { winner: Seat | null } | null;
    if (ended) {
      void recordGameResult(outcome.room, ended.winner).catch(() => undefined);
    }
  }

  async function handleRematch() {
    if (!code || seat === null || !playerId) return;
    const id = playerId;

    const outcome = await store.mutate(code, (room) => {
      const game = getGame(room.gameId) as GameDef | undefined;
      if (!game) return { ok: false, error: "Unknown game" };
      if (!game.result(room.state).over) {
        return { ok: false, error: "Finish this game first" };
      }

      const votes = room.rematchVotes.includes(id)
        ? room.rematchVotes
        : [...room.rematchVotes, id];

      const seatedIds = room.players.filter((p) => p !== null).map((p) => p!.id);
      const everyoneAgreed = seatedIds.every((pid) => votes.includes(pid));

      if (everyoneAgreed) return { ok: true, room: startRematch({ ...room, rematchVotes: votes }) };
      return { ok: true, room: { ...room, rematchVotes: votes } };
    });

    if (!outcome.ok) {
      send({ t: "error", message: outcome.error });
      return;
    }
    await store.publish(code);
  }

  /**
   * Relays an opaque payload to the other seat. The server never inspects it —
   * it carries WebRTC offers, answers, and ICE candidates so two peers on
   * different function instances can find each other and then talk directly.
   */
  async function handleSignal(data: unknown) {
    if (!code || seat === null) return;
    await store.publishSignal(code, { from: seat, data } satisfies SignalEnvelope);
  }

  socket.onMessage((raw) => {
    const message = parseClientMessage(raw);
    if (!message) return;

    void (async () => {
      try {
        switch (message.t) {
          case "join":
            await handleJoin(message.code, message.playerId, message.name);
            break;
          case "move":
            await handleMove(message.move);
            break;
          case "rematch":
            await handleRematch();
            break;
          case "signal":
            await handleSignal(message.data);
            break;
          case "ping":
            if (code && playerId) await store.touchPresence(code, playerId);
            send({ t: "pong" });
            break;
        }
      } catch (err) {
        console.error("[session] message handler failed", err);
        send({ t: "error", message: "Something went wrong on the server" });
      }
    })();
  });

  socket.onClose(() => {
    if (closed) return;
    closed = true;
    if (presenceTimer) clearInterval(presenceTimer);
    unsubscribe?.();
    unsubscribeSignal?.();

    // Let the opponent see us drop immediately rather than waiting for TTL.
    if (code && playerId) {
      const c = code;
      const p = playerId;
      void store
        .clearPresence(c, p)
        .then(() => store.publish(c))
        .catch(() => undefined);
    }
  });
}
