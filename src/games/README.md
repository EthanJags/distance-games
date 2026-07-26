# Adding a game

Games are plugins. Nothing outside `src/games/<id>/` needs to know a game exists
except two registry lines. The platform (rooms, websockets, presence, rematch,
scoreboard, share links) is game-agnostic and you get all of it for free.

> **Building something realtime?** This page covers **turn-based** games, where
> the server is authoritative and every move is a round trip. Anything running at
> 60fps — a racer, a shooter, pong — works differently: it runs peer-to-peer over
> a WebRTC data channel, because pushing per-frame state through the server would
> be thousands of Redis publishes per match. See **[REALTIME.md](./REALTIME.md)**.

## 1. Create the folder

```
src/games/<id>/
  engine.ts    # pure state machine, runs on the server
  Board.tsx    # client component, renders the view and sends moves
```

## 2. Write `engine.ts`

Export a `GameDef` (see `src/games/types.ts`). It must be **pure** — no `Date.now()`,
no `Math.random()`, no I/O. The server calls it inside an optimistic-concurrency
transaction and may retry, so a non-deterministic engine will corrupt state.

```ts
export const myGame: GameDef<MyState, MyMove, MyView> = {
  id: "mygame",
  name: "My Game",
  tagline: "Short hook",
  blurb: "One or two sentences on how it's played.",
  estMinutes: 5,

  createInitial(firstPlayer) { ... },   // MUST honour firstPlayer as the starting turn
  currentPlayer(state) { ... },   // null when nobody can move
  applyMove(state, player, move) { ... },  // MUST validate turn + legality
  result(state) { ... },
  view(state, viewer) { ... },    // MUST strip hidden info
};
```

Two rules that matter:

- **`applyMove` validates everything**, including whose turn it is. Clients are
  untrusted; a malicious client can send any move at any time.
- **`view` is the security boundary** for hidden-information games. Whatever it
  returns is sent over the wire to that player. If the opponent shouldn't see it,
  don't return it. Perfect-information games can `return state`.

Turn order is whatever your engine says. Dots & Boxes keeps the turn when a box is
closed; Battleship has a simultaneous setup phase where `currentPlayer` returns
`null`. The platform never assumes alternation.

## 3. Write `Board.tsx`

A client component (`"use client"`) taking `BoardProps<MyView>`. It renders
`props.view` and calls `props.sendMove(move)`. It must not compute outcomes or
enforce rules — the server is authoritative and will reject illegal moves with
`props.error`.

Use the shared primitives in `src/components/ui.tsx` and the design tokens in
`globals.css`. The system is Bauhaus and the palette is closed — paper, black,
and the three primaries. Four rules keep twelve games looking like one product:

- **Seat 0 is red (`var(--p0)`), seat 1 is blue (`var(--p1)`)**, in every game.
  Players learn their colour once and it never moves.
- **Seat tokens are circles, both seats.** Use `<SeatMark seat={n} />` rather
  than drawing your own — it is the one place the token shape is defined, so a
  future change lands everywhere at once. Note that colour is currently the only
  thing separating the two seats, so avoid designs where red and blue tokens sit
  adjacent with nothing else to tell them apart.
- **Yellow (`var(--accent)`) is never a player.** It is the affordance — the
  hover, the hint, the legal-move ghost, the thing you want looked at. Never
  tint a player's own mark with it.
- **Black is structure and damage.** Rules, frames, hits, sunk hulls. Don't
  reach for red to mean "bad"; red is seat 0 and nothing else.

Square corners throughout. The only round things in the system are the ones that
are round objects in their own right: seat tokens, Connect Four's discs, the dots
in Dots & Boxes.

## 4. Register it

```ts
// src/games/registry.ts
import { myGame } from "./mygame/engine";
export const GAME_LIST: GameDef[] = [connect4, dotsAndBoxes, battleship, myGame];
```

```ts
// src/games/boards.ts
mygame: dynamic(() => import("./mygame/Board")),
```

That's it. The landing page, room creation, join-by-code, reconnect, presence, and
rematch all pick it up automatically.
