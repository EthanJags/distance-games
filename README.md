# Distance Games

Games over WebSockets for two to four players. Start a session, share its link
or six-character code, and play game after game with people anywhere in the
world, in real time. A session isn't tied to one game: anyone in it picks the
next one, the scoreboard carries across, and someone who arrives mid-game is
dealt into the next.

**Live:** https://distance-games.vercel.app

Three games ship today — Connect Four, Dots & Boxes, and Battleship — chosen to
stress different parts of the realtime layer: simple alternating turns, variable
turn order, and hidden information.

## How it works

The server is authoritative. Browsers send moves and receive state; they never
decide anything. Every game is a pure state machine (`src/games/*/engine.ts`)
that validates its own moves, including whose turn it is.

Two constraints shaped the architecture, both from Vercel's WebSocket model:

**No instance affinity.** The two players in a room routinely land on different
function instances, and a reconnect can move a player between them. So room
state lives in Redis, and every change is announced on a pub/sub channel that
each instance relays to whichever sockets it happens to be holding. In-memory
rooms would silently half-work — one player seeing moves the other never gets.

**Connections die on schedule.** A socket is cut when the function hits its
duration ceiling, so reconnecting is normal operation rather than an error path.
The client reconnects with backoff and re-joins; identity is a stable id in
`localStorage`, so you reclaim your seat and the game is exactly where you left
it.

Hidden information is enforced by `view(state, viewer)`, which projects the
authoritative state down to what one player is allowed to know. Battleship's
fleets are never sent to the opponent — a ship only appears once it's sunk.

## Realtime games

Connect Four, Dots & Boxes, and Battleship are turn-based, and the description
above is the whole story for them. Ping Pong, Circuit, and Standoff run at 60fps,
which the model above cannot carry: pushing per-frame state through the server
would be thousands of Redis publishes per match and would feel awful besides.

So realtime games run **peer-to-peer over a WebRTC data channel**. Our WebSocket
carries only signalling — a handful of messages to introduce the two browsers —
and then gets out of the way. Seat 0 hosts the simulation; seat 1 runs the same
pure `step` locally to render a full 60fps between the host's 20Hz snapshots, and
reconciles when one lands.

Two consequences worth knowing:

- **The host can cheat**, in a way a Connect Four player cannot. These are games
  you play with someone you invited, and that's the price of input latency that
  feels local.
- **Not every network pair can connect.** We use public STUN and run no TURN
  relay, so a small share of connections fall back to relaying through the
  WebSocket. That path works but is slower, and every message on it is a Redis
  publish — the stage shows `relay` instead of `p2p` when it happens.

Each realtime game also registers a trivial server-side state machine that records
only the winner, which is what lets rooms, the scoreboard, rematch, and match
history treat every game identically. See
[`src/games/REALTIME.md`](src/games/REALTIME.md).

## Layout

```
src/games/<id>/engine.ts        game logic — a state machine, or a pure simulation
src/games/<id>/Board.tsx        turn-based UI for that game
src/games/<id>/Stage.tsx        realtime canvas renderer for that game
src/games/registry.ts           server registry — one line per game
src/games/boards.ts             client registry — turn-based
src/games/realtime.ts           client registry — realtime simulations
src/games/stages.ts             client registry — realtime renderers
src/lib/realtime/peer.ts        WebRTC data channel + relay fallback
src/lib/realtime/useRealtimeMatch.ts   the shared 60fps loop
src/server/session.ts           per-connection logic, transport-agnostic
src/server/store.ts             Redis-backed rooms + pub/sub + signalling relay
src/app/api/ws/route.ts         the Vercel WebSocket endpoint
scripts/ws-dev.ts               local stand-in for that endpoint
```

Adding a game means adding one folder and two registry lines. Rooms, presence,
reconnects, share links, scoreboard, and rematch are all game-agnostic and come
for free. See `src/games/README.md`.

## Local development

Needs a Redis instance. Either point `REDIS_URL` at the provisioned Upstash
database (`vercel env pull`) or run one locally:

```bash
docker run -d --name dg-redis -p 6379:6379 redis:7-alpine
```

`experimental_upgradeWebSocket()` requires the Vercel runtime and throws under
`next dev`, so local development runs the socket server as a separate process.
It executes the same `handleConnection` logic the deployed endpoint does.

```bash
pnpm install
pnpm dev     # Next, on :3000
pnpm ws      # websocket server, on :3001
```

`NEXT_PUBLIC_WS_URL` points the client at `:3001` locally. It is unset in
production, where the client falls back to same-origin `/api/ws`.

## Testing

`pnpm e2e` drives two independent WebSocket clients through complete games of
all three titles — the same path two real people take. It covers turn
enforcement, hidden information, illegal moves, disconnect/reconnect, room
capacity, and rematch.

Point it at any environment:

```bash
pnpm e2e
E2E_HTTP=https://distance-games.vercel.app \
E2E_WS=wss://distance-games.vercel.app/api/ws pnpm e2e
```

`pnpm bot <CODE>` joins a room as a second player that plays legal moves, so you
can test the UI in a browser against a live opponent.

`pnpm auth` checks accounts and saved history end to end: it signs up a fresh
account over HTTP, carries that session cookie onto a WebSocket, plays a full
game, and asserts the result appears in `/api/history` with the right outcome,
opponent, and room. That crossing — HTTP sign-up, then a socket upgrade that has
to resolve the same cookie, then a Postgres write off the move's critical path —
is where this feature breaks silently, so it's worth its own harness.

`pnpm sim` checks the realtime engines headlessly. The peer-to-peer design rests
entirely on `step` being pure and deterministic — the host and guest run it
independently and nothing at runtime can detect them disagreeing — so this
asserts that identical seeds and inputs produce byte-identical worlds, that
`step` never mutates its argument, and that each game can actually reach a
winner (a scripted autopilot drives the full race distance).
