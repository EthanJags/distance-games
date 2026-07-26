# Adding a game

Games are plugins. Nothing outside `src/games/<id>/` needs to know a game exists
except two registry lines. The platform (rooms, websockets, presence, rematch,
scoreboard, share links) is game-agnostic and you get all of it for free.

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
`globals.css`. Seat 0 is always amber (`var(--p0)`), seat 1 always cyan
(`var(--p1)`), in every game — players learn their colour once.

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
