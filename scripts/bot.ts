/**
 * A second player you can point at a room, so the browser UI can be tested
 * against a real opponent over a real socket.
 *
 *   pnpm bot <ROOMCODE> [name]
 *
 * It plays legal-but-simple moves for whichever game the room is running and
 * keeps going through rematches until you stop it.
 */
import WebSocket from "ws";
import { randomFleet } from "../src/games/battleship/engine";
import type { RoomSnapshot, ServerMessage } from "../src/server/protocol";

const WS = process.env.E2E_WS ?? "ws://localhost:3001/api/ws";
const code = (process.argv[2] ?? "").toUpperCase();
const name = process.argv[3] ?? "Robo";

if (!code) {
  console.error("usage: pnpm bot <ROOMCODE> [name]");
  process.exit(1);
}

const playerId = `bot-${code}`;
const ws = new WebSocket(WS);

/** Small delay so a human watching the browser can see moves land one at a time. */
const THINK_MS = 700;
let acting = false;

type C4 = { board: (number | null)[] };
type Dots = { h: (number | null)[]; v: (number | null)[] };
type Bs = { phase: string; submitted: [boolean, boolean]; outgoing: { idx: number }[] };

function pickMove(snapshot: RoomSnapshot): unknown | null {
  const view = snapshot.view;

  if (snapshot.gameId === "connect4") {
    const { board } = view as C4;
    const open = [0, 1, 2, 3, 4, 5, 6].filter((c) => board[c] === null); // top row empty
    if (!open.length) return null;
    return { col: open[Math.floor(Math.random() * open.length)] };
  }

  if (snapshot.gameId === "dots") {
    const { h, v } = view as Dots;
    const hi = h.findIndex((e) => e === null);
    if (hi >= 0) return { type: "h", r: Math.floor(hi / 4), c: hi % 4 };
    const vi = v.findIndex((e) => e === null);
    if (vi >= 0) return { type: "v", r: Math.floor(vi / 5), c: vi % 5 };
    return null;
  }

  if (snapshot.gameId === "battleship") {
    const bs = view as Bs;
    if (bs.phase === "placing") {
      if (bs.submitted[snapshot.seat]) return null;
      return { type: "place", placements: randomFleet() };
    }
    const fired = new Set(bs.outgoing.map((s) => s.idx));
    const open: number[] = [];
    for (let i = 0; i < 100; i++) if (!fired.has(i)) open.push(i);
    if (!open.length) return null;
    return { type: "fire", idx: open[Math.floor(Math.random() * open.length)] };
  }

  return null;
}

ws.on("open", () => {
  console.log(`[bot] joining ${code} as ${name}`);
  ws.send(JSON.stringify({ t: "join", code, playerId, name }));
  setInterval(() => ws.send(JSON.stringify({ t: "ping" })), 8000);
});

ws.on("message", (raw) => {
  const msg = JSON.parse(String(raw)) as ServerMessage;

  if (msg.t === "error") {
    console.log(`[bot] ${msg.fatal ? "fatal: " : ""}${msg.message}`);
    if (msg.fatal) process.exit(1);
    return;
  }
  if (msg.t !== "snapshot") return;

  const snapshot = msg.room;

  if (snapshot.result.over) {
    if (!snapshot.rematchVotes.includes(playerId)) {
      console.log("[bot] game over — voting for a rematch");
      setTimeout(() => ws.send(JSON.stringify({ t: "rematch" })), 1200);
    }
    return;
  }

  // Battleship placement happens with no turn assigned, so check for work first.
  const move = pickMove(snapshot);
  const isPlacement =
    snapshot.gameId === "battleship" && (snapshot.view as Bs).phase === "placing";

  if (!move) return;
  if (!isPlacement && !snapshot.isMyTurn) return;
  if (acting) return;

  acting = true;
  setTimeout(() => {
    console.log(`[bot] ${JSON.stringify(move)}`);
    ws.send(JSON.stringify({ t: "move", move }));
    acting = false;
  }, THINK_MS);
});

ws.on("close", () => {
  console.log("[bot] disconnected");
  process.exit(0);
});
