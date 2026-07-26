# Adding a realtime game

Turn-based games (Connect Four, Dots & Boxes, Battleship) are server-authoritative:
every move is a round trip, and `src/games/README.md` covers them.

Realtime games — anything running at 60fps — can't work that way. The per-tick
traffic would be thousands of Redis publishes per match and would feel awful
besides. So they run **peer-to-peer over a WebRTC data channel**, with our
WebSocket used only to exchange a handful of signalling messages.

You write two files and nothing else. The netcode is already built.

```
src/games/<id>/engine.ts   pure simulation — runs identically on both peers
src/games/<id>/Stage.tsx   canvas renderer + input capture
```

## The model

**Seat 0 hosts.** It owns the authoritative world and publishes a snapshot 20
times a second. **Seat 1 runs the identical `step` locally** so it renders a full
60fps between snapshots, then reconciles when one arrives. Both peers build their
starting world from the same server-issued `seed`, so neither has to wait.

The trade is explicit and worth knowing: the host could cheat, in a way a Connect
Four player cannot. These are games you play with someone you invited.

## `engine.ts`

Export a `RealtimeGameDef<World, Input>` (see `src/games/types.ts`).

```ts
export const myGame: RealtimeGameDef<MyWorld, MyInput> = {
  kind: "realtime",
  id: "mygame",
  name: "My Game",
  tagline: "Short hook",
  blurb: "One or two sentences.",
  estMinutes: 5,

  dt: 1 / 60,          // fixed timestep, seconds
  width: 800,          // logical field size; the stage scales to fit
  height: 500,

  createWorld(seed) { ... },
  emptyInput() { ... },
  step(world, inputs, dt) { ... },   // inputs[seat] is that seat's latest input
  result(world) { ... },
  reconcile(predicted, authoritative, viewer) { ... },  // optional
};
```

### `step` must be pure and deterministic

This is the rule everything else depends on. Both peers run `step` on their own
machine; if it can disagree, the two screens drift apart.

- **No `Math.random()`.** Thread a PRNG through the world, seeded from `seed`.
  A tiny xorshift is plenty.
- **No `Date.now()` or `performance.now()`.** `dt` is the only clock.
- **No DOM, no I/O, no mutation of the input world** — return a new one.
- **No auto-incrementing module state.** Bullet ids and the like are counters
  that live *in the world*, not in a module variable.

`step` may be called several times in one frame (catch-up) or not at all (a
finished match freezes), so it must be safe to call at any rate.

**Run `pnpm sim` after writing an engine.** Nothing at runtime can detect two
peers disagreeing — the screens just quietly drift apart. That check runs your
engine twice with identical seeds and inputs and asserts the resulting worlds are
byte-identical, that `step` didn't mutate its argument, and that the game can
reach a winner. Add your game to `scripts/sim-check.ts` with a controller that
drives it to a result.

### `reconcile` — implement it if the player controls something directly

Without it the guest hard-snaps to the host's world 20 times a second, which
rubber-bands whatever the guest is steering. The usual fix is to take the
authoritative world but keep the viewer's own entity where the local prediction
put it:

```ts
reconcile(predicted, authoritative, viewer) {
  const paddles = [...authoritative.paddles] as [Paddle, Paddle];
  paddles[viewer] = predicted.paddles[viewer];   // trust local input for my own
  return { ...authoritative, paddles };
}
```

## `Stage.tsx`

A client component taking `StageProps<World, Input>` and **default-exporting** the
component (it loads via `next/dynamic`).

```tsx
"use client";
import type { StageProps } from "@/games/types";

export default function MyStage({ worldRef, seat, setInput, net, result }: StageProps<MyWorld, MyInput>) { ... }
```

- **`worldRef` is a ref, not a value.** It changes 60 times a second; rendering
  it through React would thrash. Read `worldRef.current` inside your own
  `requestAnimationFrame` loop and draw to a `<canvas>`.
- **`setInput(input)`** publishes this browser's input. Call it from event
  handlers or once per frame; it's read once per tick.
- **Never mutate `worldRef.current`** and never step the simulation yourself.
- Clean up every listener and cancel the animation frame on unmount.

### Canvas specifics

- Size the canvas to its container and multiply by `devicePixelRatio`, then
  `ctx.scale(dpr, dpr)` — otherwise it's blurry on retina.
- Letterbox: keep the game's aspect ratio, scale logical → screen coordinates.
- CSS variables don't work in canvas. Use the literal palette below.
- Draw a clear state when the opponent hasn't connected yet, and an overlay when
  `result.over`.
- Show `net.mode` somewhere small: `p2p` is the good path, `relay` means the peer
  connection failed and it's going through the server (slower), `connecting` is
  still negotiating.

## Palette (literal hex — canvas can't read CSS vars)

The system is Bauhaus: paper ground, black rules, three primaries with fixed jobs.

```ts
const PAPER  = "#f0ebdf";  // field background
const CARD   = "#ffffff";
const INK    = "#141310";  // rules, structure, text
const MUTED  = "#6d6759";
const FAINT  = "#d5cebc";
const P0     = "#d5311f";  // seat 0 — always
const P1     = "#1b4a9c";  // seat 1 — always
const ACCENT = "#f0b510";  // never a player: affordances, highlights, pickups
```

Square corners, flat fills, no gradients or blurs. Seat 0 is red and seat 1 is
blue in every game, so a player learns their colour once.

## Register it

```ts
// src/games/realtime.ts
export const REALTIME_GAMES = { ..., mygame: myGame };
```

```ts
// src/games/stages.ts
mygame: stage(() => import("./mygame/Stage") as never),
```

`registry.ts` wraps every realtime game in `realtimeServerGame()`, which gives it
a trivial server-side state machine that records only the result — so rooms, the
scoreboard, rematch, and match history all work with no further wiring.
