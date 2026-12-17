import { getGame } from "@/games/registry";
import type { GameDef, Seat } from "@/games/types";
import {
  backToChoosing,
  inGame,
  normalizeCode,
  recordResult,
  seatOf,
  seatPlayer,
  startGame,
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

/** Ids of the seated players whose connection is live right now. */
async function presentIds(room: Room): Promise<Set<string>> {
  const ids = room.players.map((p) => p?.id ?? "__none__");
  const flags = await getStore().presence(room.code, ids);
  return new Set(room.players.flatMap((p, i) => (p !== null && flags[i] ? [p.id] : [])));
}

async function buildSnapshot(room: Room, seat: Seat): Promise<RoomSnapshot> {
  const game = room.gameId === null ? null : (getGame(room.gameId) as GameDef | undefined);
  if (game === undefined) throw new Error(`Unknown game ${room.gameId}`);

  const store = getStore();
  const flags = await store.presence(
    room.code,
    room.players.map((p) => p?.id ?? "__none__")
  );
  const memberPresence = room.players.map((p, i) => p !== null && flags[i] === true);
  const queuedGame = room.queued ? getGame(room.queued.gameId) : undefined;

  const base = {
    code: room.code,
    seat,
    members: room.players,
    memberPresence,
    queued:
      room.queued && queuedGame
        ? { gameId: room.queued.gameId, gameName: queuedGame.name, seats: room.queued.seats }
        : null,
    wins: room.wins,
    draws: room.draws,
    rematchVotes: room.rematchVotes,
    version: room.version,
  };

  if (game === null) {
    return {
      ...base,
      gameId: null,
      gameName: null,
      playing: true,
      players: [],
      presence: [],
      seatCount: 0,
      view: null,
      isMyTurn: false,
      turnSeat: null,
      result: { over: false },
      status: null,
    };
  }

  const playing = inGame(room, seat);
  const turnSeat = game.currentPlayer(room.state);
  return {
    ...base,
    gameId: game.id,
    gameName: game.name,
    playing,
    players: room.players.slice(0, room.seatCount),
    presence: memberPresence.slice(0, room.seatCount),
    seatCount: room.seatCount,
    // Someone watching gets no view at all: every view is some seat's view, and
    // in a game with hidden information that would show them a hand.
    view: playing ? game.view(room.state, seat) : null,
    isMyTurn: playing && turnSeat === seat,
    turnSeat,
    result: game.result(room.state),
    status: playing && game.statusFor ? (game.statusFor(room.state, seat) ?? null) : null,
  };
}

/**
 * Starts a queued game once enough people are here. Called after every join;
 * does nothing until the count is reached, and nothing at all once someone has
 * picked a game by hand.
 */
async function startQueued(code: string): Promise<void> {
  const store = getStore();
  const before = await store.get(code);
  if (!before?.queued || before.gameId !== null) return;
  const present = await presentIds(before);
  if (present.size < before.queued.seats) return;

  const outcome = await store.mutate(code, (room) => {
    if (!room.queued || room.gameId !== null) return { ok: false, error: "nothing queued" };
    return startGame(room, room.queued.gameId, present);
  });
  if (outcome.ok) await store.publish(code);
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
        if (room.gameId !== null && !getGame(room.gameId)) {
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

    // Tell the others we're here, then render our own view.
    await store.publish(code);
    await pushSnapshot();

    // The arrival a queued game was waiting for.
    await startQueued(code);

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
      endedWith = null;
      if (room.gameId === null) return { ok: false, error: "Pick a game first" };
      if (!inGame(room, mySeat)) return { ok: false, error: "You're watching this one — you'll be in the next game" };
      const game = getGame(room.gameId) as GameDef | undefined;
      if (!game) return { ok: false, error: "Unknown game" };

      const wasOver = game.result(room.state).over;
      const applied = game.applyMove(room.state, mySeat, move);
      if (!applied.ok) return { ok: false, error: applied.error };

      let next: Room = { ...room, state: applied.state };

      // Record the scoreboard exactly once, on the transition into "over".
      const after = game.result(applied.state);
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

  /** True when the session is free to start something: choosing, or the game is over. */
  function canStart(room: Room): boolean {
    if (room.gameId === null) return true;
    const game = getGame(room.gameId) as GameDef | undefined;
    return !game || game.result(room.state).over;
  }

  /**
   * Same game again, once everyone here has asked. Anyone who arrived during
   * the last game is dealt in, so their vote counts too.
   */
  async function handleRematch() {
    if (!code || seat === null || !playerId) return;
    const id = playerId;
    const before = await store.get(code);
    if (!before) return;
    const present = await presentIds(before);
    present.add(id);

    const outcome = await store.mutate(code, (room) => {
      if (room.gameId === null) return { ok: false, error: "Pick a game first" };
      if (!canStart(room)) return { ok: false, error: "Finish this game first" };

      const votes = room.rematchVotes.includes(id)
        ? room.rematchVotes
        : [...room.rematchVotes, id];

      const here = room.players.filter((p) => p !== null && present.has(p.id)).map((p) => p!.id);
      const everyoneAgreed = here.every((pid) => votes.includes(pid));
      if (!everyoneAgreed) return { ok: true, room: { ...room, rematchVotes: votes } };

      return startGame(room, room.gameId, present);
    });

    if (!outcome.ok) {
      send({ t: "error", message: outcome.error });
      return;
    }
    await store.publish(code);
  }

  /** Starts a game with everyone here. Anyone seated may, between games. */
  async function handlePick(gameId: unknown) {
    if (!code || seat === null || !playerId) return;
    if (typeof gameId !== "string" || !getGame(gameId)) {
      send({ t: "error", message: "Unknown game" });
      return;
    }
    const before = await store.get(code);
    if (!before) return;
    const present = await presentIds(before);
    present.add(playerId);

    const outcome = await store.mutate(code, (room) => {
      if (!canStart(room)) return { ok: false, error: "Finish this game first" };
      return startGame(room, gameId, present);
    });
    if (!outcome.ok) {
      send({ t: "error", message: outcome.error });
      return;
    }
    await store.publish(code);
  }

  /**
   * Back to choosing. Between games anyone may; mid-game only someone playing
   * it, so a person watching cannot end a game they are not in.
   */
  async function handleChoose() {
    if (!code || seat === null) return;
    const mySeat = seat;
    const outcome = await store.mutate(code, (room) => {
      if (room.gameId === null) return { ok: true, room };
      if (!canStart(room) && !inGame(room, mySeat)) {
        return { ok: false, error: "Only the players can end a game in progress" };
      }
      return { ok: true, room: backToChoosing(room) };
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
          case "pick":
            await handlePick(message.gameId);
            break;
          case "choose":
            await handleChoose();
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
