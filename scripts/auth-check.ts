/**
 * End-to-end check for accounts and saved history.
 *
 * The interesting path isn't sign-in on its own — it's whether a signed-in
 * player's finished game actually lands in their history. That crosses three
 * boundaries: an HTTP sign-up, a WebSocket upgrade that has to resolve the same
 * session cookie, and a Postgres write that happens off the move's critical
 * path. Any one of them can be quietly broken while the others look fine.
 *
 *   pnpm auth
 *   E2E_HTTP=https://distance-games.vercel.app E2E_WS=wss://distance-games.vercel.app/api/ws pnpm auth
 */
import WebSocket from "ws";
import type { RoomSnapshot, ServerMessage } from "../src/server/protocol";

const HTTP = process.env.E2E_HTTP ?? "http://localhost:3000";
const WS = process.env.E2E_WS ?? "ws://localhost:3001/api/ws";
const TIMEOUT = 15000;

let passed = 0;
let failed = 0;
const failures: string[] = [];

function check(label: string, ok: boolean, detail?: string) {
  if (ok) {
    passed++;
    console.log(`  [32m✓[0m ${label}`);
  } else {
    failed++;
    failures.push(label);
    console.log(`  [31m✗[0m ${label}${detail ? ` — ${detail}` : ""}`);
  }
}

/** Signs up a fresh account and returns the cookie header a browser would send. */
async function signUp(): Promise<{ cookie: string; email: string; name: string }> {
  const stamp = Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  const email = `history-check-${stamp}@example.com`;
  const name = `Tester ${stamp.slice(-4)}`;

  const res = await fetch(`${HTTP}/api/auth/sign-up/email`, {
    method: "POST",
    // Better Auth rejects state-changing requests without an Origin as a CSRF
    // guard. A browser always sends one; this harness has to say so explicitly.
    headers: { "content-type": "application/json", Origin: HTTP },
    body: JSON.stringify({ email, password: "correct-horse-battery", name }),
  });
  if (!res.ok) throw new Error(`sign-up failed: ${res.status} ${await res.text()}`);

  // Replay every cookie the server set, exactly as a browser would.
  const raw = res.headers.getSetCookie?.() ?? [];
  const cookie = raw.map((c) => c.split(";")[0]).join("; ");
  if (!cookie) throw new Error("sign-up returned no session cookie");
  return { cookie, email, name };
}

class Client {
  private ws: WebSocket | null = null;
  snapshot: RoomSnapshot | null = null;
  errors: string[] = [];
  private waiters: { predicate: () => boolean; resolve: () => void }[] = [];

  constructor(
    readonly id: string,
    private readonly cookie?: string
  ) {}

  async connect(): Promise<void> {
    await new Promise<void>((resolve, reject) => {
      // The cookie is what makes this connection *someone*. Without it the seat
      // is anonymous and no history row is written.
      const ws = new WebSocket(WS, this.cookie ? { headers: { Cookie: this.cookie } } : undefined);
      this.ws = ws;
      const timer = setTimeout(() => reject(new Error(`${this.id}: connect timed out`)), TIMEOUT);
      ws.on("open", () => {
        clearTimeout(timer);
        resolve();
      });
      ws.on("error", (err) => {
        clearTimeout(timer);
        reject(err);
      });
      ws.on("message", (raw) => {
        const msg = JSON.parse(String(raw)) as ServerMessage;
        if (msg.t === "snapshot") this.snapshot = msg.room;
        else if (msg.t === "error" && !msg.fatal) this.errors.push(msg.message);
        this.waiters = this.waiters.filter((w) => {
          if (!w.predicate()) return true;
          w.resolve();
          return false;
        });
      });
    });
  }

  async until(what: string, predicate: () => boolean): Promise<void> {
    if (predicate()) return;
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error(`${this.id}: timed out waiting for ${what}`)),
        TIMEOUT
      );
      this.waiters.push({
        predicate,
        resolve: () => {
          clearTimeout(timer);
          resolve();
        },
      });
    });
  }

  send(payload: unknown) {
    this.ws?.send(JSON.stringify(payload));
  }
  join(code: string, name: string) {
    this.send({ t: "join", code, playerId: this.id, name });
  }
  move(move: unknown) {
    this.send({ t: "move", move });
  }
  rematch() {
    this.send({ t: "rematch" });
  }
  close() {
    this.ws?.close();
  }
}

async function createRoom(gameId: string): Promise<string> {
  const res = await fetch(`${HTTP}/api/rooms`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ gameId }),
  });
  const data = (await res.json()) as { code?: string };
  if (!data.code) throw new Error("could not create room");
  return data.code;
}

async function bothSee(a: Client, b: Client, mover: Client, move: unknown) {
  const beforeA = a.snapshot?.version ?? -1;
  const beforeB = b.snapshot?.version ?? -1;
  mover.move(move);
  await Promise.all([
    a.until("a to update", () => (a.snapshot?.version ?? -1) > beforeA),
    b.until("b to update", () => (b.snapshot?.version ?? -1) > beforeB),
  ]);
}

type HistoryResponse = {
  user?: { name: string; email: string };
  summary?: { played: number; wins: number; losses: number; draws: number };
  games?: { gameId: string; gameName: string; roomCode: string; outcome: string; opponentName: string | null }[];
  error?: string;
};

async function readHistory(cookie: string): Promise<HistoryResponse> {
  const res = await fetch(`${HTTP}/api/history`, { headers: { Cookie: cookie } });
  return (await res.json()) as HistoryResponse;
}

/** Seat 0 takes the bottom row 0-3 while seat 1 stacks column 6. */
async function playConnect4(a: Client, b: Client) {
  for (const col of [0, 1, 2]) {
    await bothSee(a, b, a, { col });
    await bothSee(a, b, b, { col: 6 });
  }
  await bothSee(a, b, a, { col: 3 });
}

async function main() {
  console.log("[1mAccounts and saved history[0m");
  console.log(`http ${HTTP}  ws ${WS}`);

  console.log("\n[1mSign up[0m");
  const account = await signUp();
  check("a new account can be created", Boolean(account.cookie));

  const anon = await readHistory("");
  check("history requires a session", anon.error === "Not signed in", JSON.stringify(anon).slice(0, 80));

  const before = await readHistory(account.cookie);
  check("a new account has an empty history", before.summary?.played === 0, JSON.stringify(before.summary));
  check("history identifies the signed-in user", before.user?.email === account.email);

  console.log("\n[1mPlay a game while signed in[0m");
  const code = await createRoom("connect4");
  const signedIn = new Client("hist-signed-in", account.cookie);
  const guest = new Client("hist-anon");

  await signedIn.connect();
  signedIn.join(code, account.name);
  await signedIn.until("seat", () => signedIn.snapshot !== null);

  await guest.connect();
  guest.join(code, "Anon");
  await guest.until("seat", () => guest.snapshot !== null);
  await signedIn.until("opponent", () => signedIn.snapshot?.players[1] !== null);

  check("the signed-in player takes seat 0", signedIn.snapshot?.seat === 0);

  await playConnect4(signedIn, guest);
  check("the game finished", signedIn.snapshot?.result.over === true);
  check(
    "the signed-in player won",
    signedIn.snapshot?.result.over === true && signedIn.snapshot.result.winner === 0
  );

  // The write is deliberately off the move's critical path, so give it a moment.
  await new Promise((r) => setTimeout(r, 1500));

  const after = await readHistory(account.cookie);
  check("the game was saved to history", (after.summary?.played ?? 0) === 1, JSON.stringify(after.summary));
  check("it was recorded as a win", after.summary?.wins === 1);
  check("the game is listed", (after.games?.length ?? 0) === 1);
  check("the row names the game", after.games?.[0]?.gameName === "Connect Four", after.games?.[0]?.gameName);
  check("the row records the room", after.games?.[0]?.roomCode === code);
  check("the row records the opponent", after.games?.[0]?.opponentName === "Anon", String(after.games?.[0]?.opponentName));

  console.log("\n[1mA second game in the same room[0m");
  signedIn.rematch();
  guest.rematch();
  await Promise.all([
    signedIn.until("reset", () => signedIn.snapshot?.result.over === false),
    guest.until("reset", () => guest.snapshot?.result.over === false),
  ]);

  // Seat 1 moves first after a rematch, so let the anonymous player take this one.
  for (const col of [0, 1, 2]) {
    await bothSee(signedIn, guest, guest, { col });
    await bothSee(signedIn, guest, signedIn, { col: 6 });
  }
  await bothSee(signedIn, guest, guest, { col: 3 });

  check("the second game finished", signedIn.snapshot?.result.over === true);
  await new Promise((r) => setTimeout(r, 1500));

  const final = await readHistory(account.cookie);
  check("both games are saved", (final.summary?.played ?? 0) === 2, JSON.stringify(final.summary));
  check("the loss is recorded separately", final.summary?.losses === 1, JSON.stringify(final.summary));
  check("wins and losses are distinguished", final.summary?.wins === 1 && final.summary?.losses === 1);
  check(
    "each game in the series is its own row",
    new Set(final.games?.map((g) => g.outcome)).size === 2,
    JSON.stringify(final.games?.map((g) => g.outcome))
  );

  signedIn.close();
  guest.close();

  console.log(
    `\n[1m${passed} passed, ${failed} failed[0m` +
      (failed ? `\n[31m${failures.join("\n")}[0m` : "")
  );
  process.exit(failed ? 1 : 0);
}

main().catch((err) => {
  console.error("\n[31mharness crashed[0m", err);
  process.exit(1);
});
