/**
 * End-to-end multiplayer test.
 *
 * Drives two independent WebSocket clients through complete games of all three
 * titles against the real server and real Redis — the same path two people in
 * different countries take. Covers turn enforcement, hidden information,
 * illegal-move rejection, disconnect/reconnect, room capacity, and rematch.
 *
 *   pnpm ws & pnpm dev      # then:
 *   pnpm e2e
 */
import WebSocket from "ws";
import type { RoomSnapshot, ServerMessage } from "../src/server/protocol";

const HTTP = process.env.E2E_HTTP ?? "http://localhost:3000";
const WS = process.env.E2E_WS ?? "ws://localhost:3001/api/ws";
const TIMEOUT = 10000;

let passed = 0;
let failed = 0;
const failures: string[] = [];

function check(label: string, condition: boolean, detail?: string) {
  if (condition) {
    passed++;
    console.log(`  [32m✓[0m ${label}`);
  } else {
    failed++;
    failures.push(label);
    console.log(`  [31m✗[0m ${label}${detail ? ` — ${detail}` : ""}`);
  }
}

function sleep(ms: number) {
  return new Promise((r) => setTimeout(r, ms));
}

class Player {
  readonly id: string;
  private ws: WebSocket | null = null;
  snapshot: RoomSnapshot | null = null;
  errors: string[] = [];
  fatal: string | null = null;
  /** Signals relayed from the other seat — how realtime games find each other. */
  signals: { from: number; data: unknown }[] = [];
  private waiters: { predicate: () => boolean; resolve: () => void }[] = [];

  constructor(
    readonly label: string,
    id?: string
  ) {
    this.id = id ?? `e2e-${label}-${Math.random().toString(36).slice(2)}`;
  }

  async connect(): Promise<void> {
    await new Promise<void>((resolve, reject) => {
      const ws = new WebSocket(WS);
      this.ws = ws;
      const timer = setTimeout(() => reject(new Error(`${this.label}: connect timed out`)), TIMEOUT);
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
        else if (msg.t === "signal") this.signals.push({ from: msg.from, data: msg.data });
        else if (msg.t === "error") {
          if (msg.fatal) this.fatal = msg.message;
          else this.errors.push(msg.message);
        }
        this.settle();
      });
    });
  }

  private settle() {
    this.waiters = this.waiters.filter((w) => {
      if (w.predicate()) {
        w.resolve();
        return false;
      }
      return true;
    });
  }

  /** Resolves once the client's own state satisfies `predicate`. */
  async until(what: string, predicate: () => boolean): Promise<void> {
    if (predicate()) return;
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error(`${this.label}: timed out waiting for ${what}`)),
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

  pick(gameId: string) {
    this.send({ t: "pick", gameId });
  }

  choose() {
    this.send({ t: "choose" });
  }

  close() {
    this.ws?.close();
    this.ws = null;
  }

  get seat() {
    return this.snapshot?.seat;
  }

  view<T = unknown>(): T {
    return this.snapshot?.view as T;
  }
}

/** A session with `gameId` queued, or an empty one when it is omitted. */
async function createRoom(gameId?: string): Promise<string> {
  const res = await fetch(`${HTTP}/api/rooms`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(gameId ? { gameId } : {}),
  });
  const data = (await res.json()) as { code?: string; error?: string };
  if (!data.code) throw new Error(`create room failed: ${data.error}`);
  return data.code;
}

/** Seats two fresh players and waits until both see a full room. */
async function seatTwo(gameId: string, labels: [string, string] = ["A", "B"]) {
  const code = await createRoom(gameId);
  const a = new Player(labels[0]);
  const b = new Player(labels[1]);
  await a.connect();
  a.join(code, "Ada");
  await a.until("seat", () => a.snapshot !== null);
  await b.connect();
  b.join(code, "Baz");
  await b.until("seat", () => b.snapshot !== null);
  // The queued game starts once both are in; wait until each has been dealt it.
  await a.until("game dealt", () => a.snapshot?.gameId === gameId && a.snapshot.view !== null);
  await b.until("game dealt", () => b.snapshot?.gameId === gameId && b.snapshot.view !== null);
  return { code, a, b };
}

/**
 * Plays `move` as `p` and waits for BOTH clients to observe the new version.
 * Waiting on only the opponent would let assertions read the mover's stale
 * snapshot, since the two pushes race.
 */
async function moveAndSync(p: Player, other: Player, move: unknown) {
  const beforeOther = other.snapshot?.version ?? -1;
  const beforeSelf = p.snapshot?.version ?? -1;
  p.move(move);
  await Promise.all([
    other.until("opponent to see the move", () => (other.snapshot?.version ?? -1) > beforeOther),
    p.until("own move to land", () => (p.snapshot?.version ?? -1) > beforeSelf),
  ]);
}

type C4View = { board: (0 | 1 | null)[]; winningLine: number[] | null };

async function testConnect4() {
  console.log("\n[1mConnect Four[0m");
  const { a, b } = await seatTwo("connect4");

  check("seats are distinct", a.seat === 0 && b.seat === 1, `${a.seat} / ${b.seat}`);
  check("seat 0 moves first", a.snapshot?.isMyTurn === true && b.snapshot?.isMyTurn === false);

  // Turn enforcement: B must not be able to move out of turn.
  b.errors = [];
  b.move({ col: 5 });
  await b.until("rejection", () => b.errors.length > 0);
  check("out-of-turn move is rejected", b.errors[0] === "Not your turn", b.errors[0]);

  // A takes the bottom row 0-3 while B stacks column 6.
  for (const col of [0, 1, 2]) {
    await moveAndSync(a, b, { col });
    await moveAndSync(b, a, { col: 6 });
  }
  await moveAndSync(a, b, { col: 3 });

  check("server declares a winner", a.snapshot?.result.over === true);
  check(
    "winner is seat 0",
    a.snapshot?.result.over === true && a.snapshot.result.winner === 0,
    JSON.stringify(a.snapshot?.result)
  );
  check("winning line is reported", (a.view<C4View>()?.winningLine?.length ?? 0) >= 4);
  check("both players agree on the result", b.snapshot?.result.over === true);
  check("scoreboard recorded the win", a.snapshot?.wins[0] === 1 && a.snapshot?.wins[1] === 0);

  // Moves after the game is over must be refused.
  a.errors = [];
  a.move({ col: 4 });
  await a.until("post-game rejection", () => a.errors.length > 0);
  check("moves after game over are rejected", a.errors[0] === "Game is already over", a.errors[0]);

  // Rematch requires both players.
  a.rematch();
  await b.until("rematch vote visible", () => (b.snapshot?.rematchVotes.length ?? 0) === 1);
  check("one vote does not reset the board", b.snapshot?.result.over === true);
  b.rematch();
  await Promise.all([
    a.until("board reset", () => a.snapshot?.result.over === false),
    b.until("board reset", () => b.snapshot?.result.over === false),
  ]);
  check("both votes start a new game", a.snapshot?.result.over === false);
  check(
    "new board is empty",
    a.view<C4View>().board.every((c) => c === null)
  );
  check("scoreboard survives the rematch", a.snapshot?.wins[0] === 1);
  check(
    "first move alternates to seat 1",
    b.snapshot?.isMyTurn === true && a.snapshot?.isMyTurn === false
  );

  a.close();
  b.close();
}

type DotsView = {
  h: (0 | 1 | null)[];
  v: (0 | 1 | null)[];
  scores: [number, number];
  turn: 0 | 1;
  edgesDrawn: number;
  lastClaimed: number[];
};

async function testDots() {
  console.log("\n[1mDots & Boxes[0m");
  const { a, b } = await seatTwo("dots");

  const players = [a, b];
  let sawExtraTurn = false;
  let guard = 0;

  // Play every edge, always by whoever currently holds the turn.
  while (!a.snapshot?.result.over && guard++ < 200) {
    const view = a.view<DotsView>();
    const mover = players[view.turn];
    const other = players[view.turn === 0 ? 1 : 0];

    let move: unknown = null;
    const hIndex = view.h.findIndex((e) => e === null);
    if (hIndex >= 0) move = { type: "h", r: Math.floor(hIndex / 4), c: hIndex % 4 };
    else {
      const vIndex = view.v.findIndex((e) => e === null);
      if (vIndex >= 0) move = { type: "v", r: Math.floor(vIndex / 5), c: vIndex % 5 };
    }
    if (!move) break;

    const turnBefore = view.turn;
    await moveAndSync(mover, other, move);
    const after = a.view<DotsView>();
    if (after.lastClaimed.length > 0 && after.turn === turnBefore) sawExtraTurn = true;
  }

  const final = a.view<DotsView>();
  check("all 40 edges were drawn", final.edgesDrawn === 40, String(final.edgesDrawn));
  check("game is over", a.snapshot?.result.over === true);
  check(
    "all 16 boxes are owned",
    final.scores[0] + final.scores[1] === 16,
    JSON.stringify(final.scores)
  );
  check("closing a box grants another turn", sawExtraTurn);
  check("edges record who drew them", final.h.every((e) => e === 0 || e === 1));

  // Re-drawing an existing edge must be refused.
  const c = new Player("C");
  a.errors = [];
  a.move({ type: "h", r: 0, c: 0 });
  await a.until("duplicate rejection", () => a.errors.length > 0);
  check("already-drawn edge is rejected", a.errors[0].length > 0, a.errors[0]);
  void c;

  a.close();
  b.close();
}

type BsView = {
  phase: string;
  myFleet: { name: string; cells: number[] }[] | null;
  enemySunk: { name: string; cells: number[] }[];
  outgoing: { idx: number; hit: boolean }[];
  enemyShipsRemaining: number;
};

async function testBattleship() {
  console.log("\n[1mBattleship[0m");
  const { a, b } = await seatTwo("battleship");

  // Distinct layouts so a leak of one player's fleet into the other's view is unmistakable.
  const aPlacements = [
    { r: 0, c: 0, dir: "h" },
    { r: 1, c: 0, dir: "h" },
    { r: 2, c: 0, dir: "h" },
    { r: 3, c: 0, dir: "h" },
    { r: 4, c: 0, dir: "h" },
  ];
  const bPlacements = [
    { r: 0, c: 9, dir: "v" },
    { r: 5, c: 9, dir: "v" },
    { r: 0, c: 8, dir: "v" },
    { r: 3, c: 8, dir: "v" },
    { r: 6, c: 8, dir: "v" },
  ];
  const bCells = [9, 19, 29, 39, 49, 59, 69, 79, 89, 8, 18, 28, 38, 48, 58, 68, 78];

  check("nobody has the turn during setup", a.snapshot?.isMyTurn === false);

  // Firing before fleets are placed must be refused.
  a.errors = [];
  a.move({ type: "fire", idx: 0 });
  await a.until("early-fire rejection", () => a.errors.length > 0);
  check("firing before setup is rejected", a.errors[0] === "Waiting for both fleets", a.errors[0]);

  // An overlapping fleet must be refused.
  a.errors = [];
  a.move({
    type: "place",
    placements: [
      { r: 0, c: 0, dir: "h" },
      { r: 0, c: 0, dir: "h" },
      { r: 2, c: 0, dir: "h" },
      { r: 3, c: 0, dir: "h" },
      { r: 4, c: 0, dir: "h" },
    ],
  });
  await a.until("overlap rejection", () => a.errors.length > 0);
  check("overlapping fleet is rejected", /overlaps/.test(a.errors[0] ?? ""), a.errors[0]);

  await moveAndSync(a, b, { type: "place", placements: aPlacements });
  check("phase waits for the second fleet", a.view<BsView>().phase === "placing");
  check("status explains the wait", (a.snapshot?.status ?? "").includes("Waiting"));

  await moveAndSync(b, a, { type: "place", placements: bPlacements });
  await a.until("firing phase", () => a.view<BsView>().phase === "firing");
  check("both fleets in starts the firing phase", a.view<BsView>().phase === "firing");

  // The security property: A's view must not contain B's ship positions.
  const aJson = JSON.stringify(a.view<BsView>());
  check(
    "opponent fleet is not leaked to the other player",
    !aJson.includes("[9,19,29,39,49]"),
    "A's view contained B's carrier"
  );
  check(
    "own fleet is visible to its owner",
    JSON.stringify(a.view<BsView>().myFleet).includes("[0,1,2,3,4]")
  );
  check("no enemy ships revealed yet", a.view<BsView>().enemySunk.length === 0);

  // A sinks B's fleet; B fires into empty water.
  const bSafeTargets = Array.from({ length: 16 }, (_, i) => 50 + i);
  for (let i = 0; i < bCells.length; i++) {
    await moveAndSync(a, b, { type: "fire", idx: bCells[i] });
    if (a.snapshot?.result.over) break;
    await moveAndSync(b, a, { type: "fire", idx: bSafeTargets[i] });
  }

  check("game ends when a fleet is sunk", a.snapshot?.result.over === true);
  check(
    "the firing player wins",
    a.snapshot?.result.over === true && a.snapshot.result.winner === a.seat
  );
  check("every enemy shot registered as a hit", a.view<BsView>().outgoing.every((s) => s.hit));
  check("no enemy ships remain", a.view<BsView>().enemyShipsRemaining === 0);
  check(
    "sunk enemy ships are now revealed",
    JSON.stringify(a.view<BsView>().enemySunk).includes("[9,19,29,39,49]")
  );

  a.close();
  b.close();
}

async function testReconnectAndCapacity() {
  console.log("\n[1mConnection handling[0m");
  const { code, a, b } = await seatTwo("connect4");

  await moveAndSync(a, b, { col: 2 });
  const versionBeforeDrop = b.snapshot?.version ?? 0;

  // A drops. B should see the seat go dark but stay reserved.
  a.close();
  await b.until("presence drop", () => b.snapshot?.presence[0] === false);
  check("opponent shows as disconnected", b.snapshot?.presence[0] === false);
  check("the empty seat is still held", b.snapshot?.players[0] !== null);

  // A comes back with the same identity.
  const aAgain = new Player("A2", a.id);
  await aAgain.connect();
  aAgain.join(code, "Ada");
  await aAgain.until("resume", () => aAgain.snapshot !== null);
  check("reconnecting reclaims the same seat", aAgain.seat === 0, String(aAgain.seat));
  check(
    "game state survived the disconnect",
    (aAgain.view<C4View>().board.filter((c) => c !== null).length ?? 0) === 1
  );
  check("it is still the right player's turn", aAgain.snapshot?.isMyTurn === false);
  await b.until("presence restored", () => b.snapshot?.presence[0] === true);
  check("opponent sees the reconnection", b.snapshot?.presence[0] === true);
  check("version advanced past the drop", (b.snapshot?.version ?? 0) > versionBeforeDrop);

  // A third person joins mid-game: seated in the session, watching this game.
  const c = new Player("C");
  await c.connect();
  c.join(code, "Cid");
  await c.until("seated as a watcher", () => c.snapshot !== null);
  check("a late arrival gets a session seat", c.seat === 2, String(c.seat));
  check("a late arrival watches rather than plays", c.snapshot?.playing === false);
  check("a watcher is shown no seat's view", c.snapshot?.view === null);
  c.errors = [];
  c.move({ col: 0 });
  await c.until("watcher's move refused", () => c.errors.length > 0);
  check("a watcher cannot move", c.errors.length > 0);
  check("the game still has two seats", c.snapshot?.seatCount === 2);

  // The session holds four; a fifth is turned away.
  const d = new Player("D");
  await d.connect();
  d.join(code, "Dot");
  await d.until("seated", () => d.snapshot !== null);
  const e = new Player("E");
  await e.connect();
  e.join(code, "Eve");
  await e.until("rejection", () => e.fatal !== null);
  check("a fifth player is turned away", e.fatal === "This session is full", String(e.fatal));
  d.close();
  e.close();

  // Joining a code that was never issued fails cleanly.
  const ghost = new Player("G");
  await ghost.connect();
  ghost.join("ZZZZZZ", "Ghost");
  await ghost.until("missing room", () => ghost.fatal !== null);
  check("unknown room codes are rejected", ghost.fatal === "That room no longer exists", String(ghost.fatal));

  aAgain.close();
  b.close();
  c.close();
  ghost.close();
}

type RealtimeRecordView = { over: boolean; winner: number | null; round: number; seed: number };

/**
 * Realtime games are played peer-to-peer, so the only things the server is
 * responsible for are relaying the signalling that lets the peers meet, and
 * recording who won. Both are tested here; the simulation itself is pure and
 * runs in the browser.
 */
async function testRealtime() {
  console.log("\n[1mRealtime (signalling + result reporting)[0m");
  const { a, b } = await seatTwo("pong");

  check("realtime games hand nobody the turn", a.snapshot?.turnSeat === null);
  check("neither player is told it's their move", a.snapshot?.isMyTurn === false);
  check("both peers get the same world seed", a.view<RealtimeRecordView>().seed === b.view<RealtimeRecordView>().seed);

  // Signalling relay: reaches the other seat, and doesn't echo to the sender.
  a.signals = [];
  b.signals = [];
  a.send({ t: "signal", data: { k: "offer", sdp: "test-offer" } });
  await b.until("signal to arrive", () => b.signals.length > 0);
  check("a signal reaches the other seat", b.signals.length === 1);
  check(
    "the relayed payload is untouched",
    JSON.stringify(b.signals[0]?.data) === JSON.stringify({ k: "offer", sdp: "test-offer" })
  );
  check("the signal is stamped with the sender's seat", b.signals[0]?.from === 0);
  check("the sender does not receive its own signal", a.signals.length === 0);

  // And back the other way, so both directions of the handshake work.
  a.signals = [];
  b.send({ t: "signal", data: { k: "answer", sdp: "test-answer" } });
  await a.until("answer to arrive", () => a.signals.length > 0);
  check("signals relay in both directions", a.signals[0]?.from === 1);

  // Only the host may report an outcome — the guest reporting would let the
  // loser declare victory.
  b.errors = [];
  b.move({ type: "result", winner: 1 });
  await b.until("guest rejection", () => b.errors.length > 0);
  check(
    "the guest cannot report a result",
    b.errors[0] === "Only the host reports the result",
    b.errors[0]
  );
  check("the match is still running", a.snapshot?.result.over === false);

  // The host reports, and it lands on the shared scoreboard.
  await moveAndSync(a, b, { type: "result", winner: 0 });
  check("the host can report a result", a.snapshot?.result.over === true);
  check(
    "the reported winner is recorded",
    a.snapshot?.result.over === true && a.snapshot.result.winner === 0
  );
  check("the scoreboard counts it", a.snapshot?.wins[0] === 1);
  check("both players see the outcome", b.snapshot?.result.over === true);

  // A second report must not be able to overwrite the first.
  a.errors = [];
  a.move({ type: "result", winner: 1 });
  await a.until("double-report rejection", () => a.errors.length > 0);
  check("a result cannot be reported twice", a.errors[0] === "Match is already over", a.errors[0]);

  // Rematch: a fresh seed, so the next match isn't a replay of the last.
  const seedBefore = a.view<RealtimeRecordView>().seed;
  a.rematch();
  b.rematch();
  await Promise.all([
    a.until("reset", () => a.snapshot?.result.over === false),
    b.until("reset", () => b.snapshot?.result.over === false),
  ]);
  check("rematch clears the result", a.snapshot?.result.over === false);
  check("rematch reseeds the world", a.view<RealtimeRecordView>().seed !== seedBefore);
  check(
    "both peers agree on the new seed",
    a.view<RealtimeRecordView>().seed === b.view<RealtimeRecordView>().seed
  );
  check("the scoreboard survives", a.snapshot?.wins[0] === 1);

  a.close();
  b.close();
}

/** One link, many games: choosing, switching, late arrivals, and the shared scoreboard. */
async function testSession() {
  console.log("\n\x1b[1mSessions\x1b[0m");
  const code = await createRoom();
  const a = new Player("A");
  const b = new Player("B");
  await a.connect();
  a.join(code, "Ada");
  await a.until("seat", () => a.snapshot !== null);
  check("an empty session opens with no game", a.snapshot?.gameId === null);
  await b.connect();
  b.join(code, "Baz");
  await b.until("seat", () => b.snapshot !== null);
  await a.until("both in the session", () => a.snapshot?.memberPresence[1] === true);
  check("nothing starts until someone picks", a.snapshot?.gameId === null);

  a.pick("connect4");
  await b.until("game dealt", () => b.snapshot?.gameId === "connect4");
  check("both are playing it", b.snapshot?.playing === true && b.snapshot?.seatCount === 2);

  // Picking again mid-game is refused.
  a.errors = [];
  a.pick("dots");
  await a.until("mid-game pick refused", () => a.errors.length > 0);
  check("you cannot switch games mid-game by picking", a.snapshot?.gameId === "connect4");

  // Win one, so there is a score to carry.
  const first = a.snapshot?.isMyTurn ? a : b;
  const second = first === a ? b : a;
  for (let i = 0; i < 3; i++) {
    await moveAndSync(first, second, { col: 0 });
    await moveAndSync(second, first, { col: 1 });
  }
  await moveAndSync(first, second, { col: 0 });
  check("the game ends", a.snapshot?.result.over === true);
  const firstSeat = first.seat!;

  // Choose another game: back to the chooser, score intact.
  b.choose();
  await a.until("back to choosing", () => a.snapshot?.gameId === null);
  check("choosing keeps the scoreboard", a.snapshot?.wins[firstSeat] === 1);

  // A third player arrives while choosing, and is dealt into the next pick.
  const c = new Player("C");
  await c.connect();
  c.join(code, "Cid");
  await c.until("seat", () => c.snapshot !== null);
  await a.until("three here", () => a.snapshot?.memberPresence[2] === true);
  a.errors = [];
  a.pick("chess");
  await a.until("chess refused for three", () => a.errors.length > 0);
  check("a game that can't seat everyone is refused", a.snapshot?.gameId === null, a.errors[0]);
  c.pick("dots");
  await a.until("dots for three", () => a.snapshot?.gameId === "dots");
  await c.until("dots for three", () => c.snapshot?.gameId === "dots");
  check("a three-player game seats all three", c.snapshot?.seatCount === 3 && c.snapshot?.playing === true);
  check("the score follows its player", a.snapshot?.wins[firstSeat] === 1);

  // Ending a game in progress goes back to choosing without scoring it.
  c.choose();
  await a.until("abandoned", () => a.snapshot?.gameId === null);
  check("an abandoned game scores nothing", (a.snapshot?.wins.reduce((x, y) => x + y, 0) ?? 0) === 1);

  // Someone who has left is dropped when the next game is dealt.
  c.close();
  await a.until("C gone", () => a.snapshot?.memberPresence[2] === false);
  a.pick("connect4");
  await b.until("duel dealt", () => b.snapshot?.gameId === "connect4");
  check("a player who left is not dealt in", b.snapshot?.seatCount === 2);
  check("and leaves the session", b.snapshot?.members[2] === null);

  a.close();
  b.close();
}

type PokerViewE2E = {
  holes: number[][];
  toAct: number | null;
  hand: number;
  stacks: number[];
  totals: number[];
  seeds?: unknown;
  deck?: unknown;
};

/** Poker online: hidden hole cards, turn enforcement, and a hand settling. */
async function testPoker() {
  console.log("\n\x1b[1mPoker\x1b[0m");
  const { a, b } = await seatTwo("poker");
  const va = a.view<PokerViewE2E>();
  const vb = b.view<PokerViewE2E>();
  check("each player sees their own two cards", va.holes[0].every((c) => c >= 0) && vb.holes[1].every((c) => c >= 0));
  check("nobody sees the other's cards", va.holes[1].every((c) => c === -1) && vb.holes[0].every((c) => c === -1));
  check("the deck and seeds never reach a client", va.seeds === undefined && va.deck === undefined);

  const mover = va.toAct === 0 ? a : b;
  const other = mover === a ? b : a;
  other.errors = [];
  other.move({ type: "call" });
  await other.until("out-of-turn rejection", () => other.errors.length > 0);
  check("acting out of turn is rejected", other.errors.length > 0);

  await moveAndSync(mover, other, { type: "fold" });
  const after = a.view<PokerViewE2E>();
  check("a fold settles the hand and deals the next", after.hand === 2);
  check(
    "chips are conserved",
    after.stacks.reduce((x, y) => x + y, 0) + after.totals.reduce((x, y) => x + y, 0) === 2000
  );
  a.close();
  b.close();
}

/** Odds chess: setup is open to either seat, then it is plain chess with a piece missing. */
async function testChessOdds() {
  console.log("\n\x1b[1mOdds chess\x1b[0m");
  const { a, b } = await seatTwo("chess-odds");
  check("nobody holds the turn while choosing odds", a.snapshot?.turnSeat === null);
  b.errors = [];
  b.move({ from: 52, to: 36 });
  await b.until("refusal", () => b.errors.length > 0);
  check("no chess moves before the odds are set", b.errors.length > 0);
  // The second seat sets them: either player may.
  b.move({ type: "odds", giver: 0, piece: "q" });
  await a.until("game on", () => (a.view<{ phase: string }>()).phase === "play");
  const v = a.view<{ phase: string; game: { board: string; whiteSeat: number } }>();
  const queen = v.game.whiteSeat === 0 ? "Q" : "q";
  check("the giver's queen is off the board", !v.game.board.includes(queen));
  check("the other side keeps theirs", v.game.board.includes(queen === "Q" ? "q" : "Q"));
  check("White now holds the turn", a.snapshot?.turnSeat === v.game.whiteSeat);
  a.close();
  b.close();
}

async function main() {
  console.log(`[1mDistance Games — two-player end-to-end[0m`);
  console.log(`http ${HTTP}  ws ${WS}`);

  await testConnect4();
  await testDots();
  await testBattleship();
  await testReconnectAndCapacity();
  await testSession();
  await testPoker();
  await testChessOdds();
  await testRealtime();

  await sleep(200);
  console.log(
    `\n[1m${passed} passed, ${failed} failed[0m` +
      (failed ? `\n[31m${failures.join("\n")}[0m` : "")
  );
  process.exit(failed ? 1 : 0);
}

main().catch((err) => {
  console.error("\n[31mharness crashed[0m", err);
  process.exit(1);
});
