import Redis from "ioredis";
import { upgradeRoom, type Room } from "@/lib/room";

/**
 * Room persistence and cross-instance fan-out.
 *
 * This exists because Vercel gives WebSocket connections NO instance affinity:
 * the two players in a room routinely land on different function instances, and
 * a reconnect can move a player between them. So authoritative state lives in
 * Redis and every state change is announced on a pub/sub channel that each
 * instance relays to whichever sockets it happens to be holding.
 */

/** What the HTTP routes answer when the store cannot be reached at all. */
export const STORE_DOWN = {
  error: "Online play is down right now — the game server can't reach its database. Same-screen and 1P still work.",
};

const ROOM_TTL_SECONDS = 60 * 60 * 12; // rooms are ephemeral; 12h is plenty
const PRESENCE_TTL_SECONDS = 30; // refreshed by heartbeat well inside this

export type MutateFn = (room: Room) => { ok: true; room: Room } | { ok: false; error: string };
export type MutateResult = { ok: true; room: Room } | { ok: false; error: string };

export interface RoomStore {
  readonly kind: "redis" | "memory";
  create(room: Room): Promise<void>;
  get(code: string): Promise<Room | null>;
  /** Read-modify-write under optimistic concurrency. `fn` must be pure and retryable. */
  mutate(code: string, fn: MutateFn): Promise<MutateResult>;
  touchPresence(code: string, playerId: string): Promise<void>;
  clearPresence(code: string, playerId: string): Promise<void>;
  presence(code: string, playerIds: string[]): Promise<boolean[]>;
  publish(code: string): Promise<void>;
  subscribe(code: string, onChange: () => void): Promise<() => void>;
  /**
   * Relays an opaque payload to the room's other sockets, wherever they are.
   * Used to carry WebRTC signalling between two peers that may be attached to
   * different function instances.
   */
  publishSignal(code: string, envelope: unknown): Promise<void>;
  subscribeSignal(code: string, onSignal: (envelope: unknown) => void): Promise<() => void>;
}

const roomKey = (code: string) => `dg:room:${code}`;
const presenceKey = (code: string, playerId: string) => `dg:pres:${code}:${playerId}`;
const channel = (code: string) => `dg:ch:${code}`;
const signalChannel = (code: string) => `dg:sig:${code}`;

/**
 * Serializes mutations within a process. Necessary because WATCH is per-connection:
 * two concurrent transactions sharing one ioredis client would clobber each other's
 * watch state. Cross-instance safety still comes from WATCH itself.
 */
function createGate() {
  let tail: Promise<unknown> = Promise.resolve();
  return function gate<T>(fn: () => Promise<T>): Promise<T> {
    const next = tail.then(fn, fn);
    tail = next.catch(() => undefined);
    return next;
  };
}

class RedisStore implements RoomStore {
  readonly kind = "redis" as const;
  private readonly pub: Redis;
  private readonly sub: Redis;
  private readonly handlers = new Map<string, Set<(payload: string) => void>>();
  private readonly gate = createGate();

  constructor(url: string) {
    const options = {
      maxRetriesPerRequest: 3,
      enableReadyCheck: true,
      lazyConnect: false,
      retryStrategy: (times: number) => Math.min(times * 200, 2000),
    };
    this.pub = new Redis(url, options);
    this.sub = new Redis(url, options);

    this.pub.on("error", (err) => console.error("[store] redis pub error", err.message));
    this.sub.on("error", (err) => console.error("[store] redis sub error", err.message));

    this.sub.on("message", (ch, payload) => {
      const set = this.handlers.get(ch);
      if (!set) return;
      for (const fn of set) {
        try {
          fn(payload);
        } catch (err) {
          console.error("[store] subscriber handler threw", err);
        }
      }
    });
  }

  async create(room: Room): Promise<void> {
    await this.pub.set(roomKey(room.code), JSON.stringify(room), "EX", ROOM_TTL_SECONDS);
  }

  async get(code: string): Promise<Room | null> {
    const raw = await this.pub.get(roomKey(code));
    return raw ? upgradeRoom(JSON.parse(raw) as Room) : null;
  }

  async mutate(code: string, fn: MutateFn): Promise<MutateResult> {
    return this.gate(async () => {
      const key = roomKey(code);
      for (let attempt = 0; attempt < 6; attempt++) {
        await this.pub.watch(key);
        const raw = await this.pub.get(key);
        if (!raw) {
          await this.pub.unwatch();
          return { ok: false, error: "That room no longer exists" };
        }

        const result = fn(upgradeRoom(JSON.parse(raw) as Room));
        if (!result.ok) {
          await this.pub.unwatch();
          return result;
        }

        const next: Room = { ...result.room, version: result.room.version + 1 };
        // exec() resolves to null when a watched key changed under us.
        const tx = await this.pub
          .multi()
          .set(key, JSON.stringify(next), "EX", ROOM_TTL_SECONDS)
          .exec();

        if (tx !== null) return { ok: true, room: next };
      }
      return { ok: false, error: "Room is busy — try that again" };
    });
  }

  async touchPresence(code: string, playerId: string): Promise<void> {
    await this.pub.set(presenceKey(code, playerId), "1", "EX", PRESENCE_TTL_SECONDS);
  }

  async clearPresence(code: string, playerId: string): Promise<void> {
    await this.pub.del(presenceKey(code, playerId));
  }

  async presence(code: string, playerIds: string[]): Promise<boolean[]> {
    if (playerIds.length === 0) return [];
    const values = await this.pub.mget(playerIds.map((id) => presenceKey(code, id)));
    return values.map((v) => v !== null);
  }

  async publish(code: string): Promise<void> {
    await this.pub.publish(channel(code), "1");
  }

  async subscribe(code: string, onChange: () => void): Promise<() => void> {
    const ch = channel(code);
    let set = this.handlers.get(ch);
    if (!set) {
      set = new Set();
      this.handlers.set(ch, set);
      await this.sub.subscribe(ch);
    }
    set.add(onChange);

    return () => {
      const current = this.handlers.get(ch);
      if (!current) return;
      current.delete(onChange);
      if (current.size === 0) {
        this.handlers.delete(ch);
        void this.sub.unsubscribe(ch).catch(() => undefined);
      }
    };
  }

  async publishSignal(code: string, envelope: unknown): Promise<void> {
    await this.pub.publish(signalChannel(code), JSON.stringify(envelope));
  }

  async subscribeSignal(
    code: string,
    onSignal: (envelope: unknown) => void
  ): Promise<() => void> {
    const ch = signalChannel(code);
    const handler = (payload: string) => {
      try {
        onSignal(JSON.parse(payload));
      } catch {
        // A malformed payload can't be anything we'd want to relay.
      }
    };

    let set = this.handlers.get(ch);
    if (!set) {
      set = new Set();
      this.handlers.set(ch, set);
      await this.sub.subscribe(ch);
    }
    set.add(handler);

    return () => {
      const current = this.handlers.get(ch);
      if (!current) return;
      current.delete(handler);
      if (current.size === 0) {
        this.handlers.delete(ch);
        void this.sub.unsubscribe(ch).catch(() => undefined);
      }
    };
  }
}

/**
 * Single-process fallback so `next dev` works with no Redis running. Correct only
 * because everything shares one process — never used on Vercel.
 */
class MemoryStore implements RoomStore {
  readonly kind = "memory" as const;
  private readonly rooms = new Map<string, Room>();
  private readonly presenceAt = new Map<string, number>();
  private readonly handlers = new Map<string, Set<(payload: string) => void>>();
  private readonly gate = createGate();

  async create(room: Room): Promise<void> {
    this.rooms.set(room.code, room);
  }

  async get(code: string): Promise<Room | null> {
    const room = this.rooms.get(code);
    return room ? (JSON.parse(JSON.stringify(room)) as Room) : null;
  }

  async mutate(code: string, fn: MutateFn): Promise<MutateResult> {
    return this.gate(async () => {
      const current = this.rooms.get(code);
      if (!current) return { ok: false, error: "That room no longer exists" };
      const result = fn(JSON.parse(JSON.stringify(current)) as Room);
      if (!result.ok) return result;
      const next: Room = { ...result.room, version: result.room.version + 1 };
      this.rooms.set(code, next);
      return { ok: true, room: next };
    });
  }

  async touchPresence(code: string, playerId: string): Promise<void> {
    this.presenceAt.set(presenceKey(code, playerId), Date.now());
  }

  async clearPresence(code: string, playerId: string): Promise<void> {
    this.presenceAt.delete(presenceKey(code, playerId));
  }

  async presence(code: string, playerIds: string[]): Promise<boolean[]> {
    const cutoff = Date.now() - PRESENCE_TTL_SECONDS * 1000;
    return playerIds.map((id) => (this.presenceAt.get(presenceKey(code, id)) ?? 0) > cutoff);
  }

  private fanOut(ch: string, payload: string) {
    const set = this.handlers.get(ch);
    if (!set) return;
    for (const fn of set) {
      try {
        fn(payload);
      } catch (err) {
        console.error("[store] handler threw", err);
      }
    }
  }

  private listen(ch: string, handler: (payload: string) => void): () => void {
    let set = this.handlers.get(ch);
    if (!set) {
      set = new Set();
      this.handlers.set(ch, set);
    }
    set.add(handler);
    return () => {
      this.handlers.get(ch)?.delete(handler);
    };
  }

  async publish(code: string): Promise<void> {
    this.fanOut(channel(code), "1");
  }

  async subscribe(code: string, onChange: () => void): Promise<() => void> {
    return this.listen(channel(code), () => onChange());
  }

  async publishSignal(code: string, envelope: unknown): Promise<void> {
    this.fanOut(signalChannel(code), JSON.stringify(envelope));
  }

  async subscribeSignal(
    code: string,
    onSignal: (envelope: unknown) => void
  ): Promise<() => void> {
    return this.listen(signalChannel(code), (payload) => {
      try {
        onSignal(JSON.parse(payload));
      } catch {
        // A malformed payload can't be anything we'd want to relay.
      }
    });
  }
}

function redisUrl(): string | undefined {
  return (
    process.env.REDIS_URL ||
    process.env.REDIS_URI ||
    process.env.KV_URL ||
    process.env.UPSTASH_REDIS_URL ||
    undefined
  );
}

// Cached on globalThis so HMR in `next dev` doesn't leak a new pair of connections
// on every file save.
const globalForStore = globalThis as unknown as { __dgStore?: RoomStore };

export function getStore(): RoomStore {
  if (globalForStore.__dgStore) return globalForStore.__dgStore;

  const url = redisUrl();
  const store: RoomStore = url ? new RedisStore(url) : new MemoryStore();
  if (!url) {
    console.warn(
      "[store] No REDIS_URL set — using in-memory rooms. Fine for local dev, broken across instances in production."
    );
  }
  globalForStore.__dgStore = store;
  return store;
}
