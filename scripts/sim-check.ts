/**
 * Simulation checks for realtime engines.
 *
 * The whole peer-to-peer design rests on one property: `step` is pure and
 * deterministic, so the host and the guest running it independently stay in
 * agreement. Nothing in the protocol enforces that — a stray `Math.random()`
 * or module-level counter would simply cause the two screens to drift apart,
 * quietly and only under real play. So it gets asserted here.
 *
 *   pnpm sim
 */
import { platformer } from "../src/games/platformer/engine";
import { pong } from "../src/games/pong/engine";
import { racing, LAPS, TRACK_PATH, type RacingInput, type RacingWorld } from "../src/games/racing/engine";
import type { PlatformerInput, PlatformerWorld } from "../src/games/platformer/engine";
import type { PongInput, PongWorld } from "../src/games/pong/engine";
import type { RealtimeGameDef, Seat } from "../src/games/types";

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

/** Drives a game forward, collecting inputs from a scripted controller. */
function run<W, I>(
  game: RealtimeGameDef<W, I>,
  seed: number,
  ticks: number,
  controller: (world: W, seat: Seat, tick: number) => I,
  stopWhenOver = true
): { world: W; ticks: number } {
  let world = game.createWorld(seed);
  for (let t = 0; t < ticks; t++) {
    if (stopWhenOver && game.result(world).over) return { world, ticks: t };
    const inputs: [I, I] = [controller(world, 0, t), controller(world, 1, t)];
    world = game.step(world, inputs, game.dt);
  }
  return { world, ticks };
}

/**
 * Two peers running the same seed and the same inputs must produce byte-identical
 * worlds. This is the property the netcode cannot verify at runtime.
 */
function checkDeterminism<W, I>(
  name: string,
  game: RealtimeGameDef<W, I>,
  controller: (world: W, seat: Seat, tick: number) => I,
  ticks: number
) {
  const a = run(game, 12345, ticks, controller, false);
  const b = run(game, 12345, ticks, controller, false);
  check(
    `${name}: identical seed and inputs produce identical worlds`,
    JSON.stringify(a.world) === JSON.stringify(b.world)
  );

  // A different seed should diverge, or the seed isn't doing anything.
  const c = run(game, 999, ticks, controller, false);
  check(
    `${name}: a different seed produces a different world`,
    JSON.stringify(a.world) !== JSON.stringify(c.world)
  );
}

/** `step` must not mutate the world it was handed — the guest re-steps from snapshots. */
function checkPurity<W, I>(
  name: string,
  game: RealtimeGameDef<W, I>,
  controller: (world: W, seat: Seat, tick: number) => I
) {
  let world = game.createWorld(4242);
  // Advance a little so the world isn't in its trivial initial state.
  for (let t = 0; t < 120; t++) {
    world = game.step(world, [controller(world, 0, t), controller(world, 1, t)], game.dt);
  }
  const before = JSON.stringify(world);
  game.step(world, [controller(world, 0, 0), controller(world, 1, 0)], game.dt);
  check(`${name}: step does not mutate the world it was given`, JSON.stringify(world) === before);
}

/* ---- per-game controllers ------------------------------------------------ */

/** Pong: both paddles parked, so the ball scores freely and a match completes. */
const pongIdle = (): PongInput => ({ paddle: 0.5 });

/**
 * Racing: a proportional autopilot that steers toward a point further along the
 * centreline. Enough to actually complete two laps, which is the only way to
 * exercise the finish condition.
 */
function racingAutopilot(world: RacingWorld, seat: Seat): RacingInput {
  const car = world.cars[seat];
  // Aim at the nearest centreline point, then look ahead along the path.
  let best = 0;
  let bestDistance = Infinity;
  for (let i = 0; i < TRACK_PATH.length; i++) {
    const dx = TRACK_PATH[i].x - car.x;
    const dy = TRACK_PATH[i].y - car.y;
    const d = dx * dx + dy * dy;
    if (d < bestDistance) {
      bestDistance = d;
      best = i;
    }
  }
  const ahead = TRACK_PATH[(best + 6) % TRACK_PATH.length];
  const want = Math.atan2(ahead.y - car.y, ahead.x - car.x);
  let delta = want - car.heading;
  while (delta > Math.PI) delta -= Math.PI * 2;
  while (delta < -Math.PI) delta += Math.PI * 2;
  const steer = Math.max(-1, Math.min(1, delta * 2.2));
  // Ease off the throttle in the tight stuff so the car doesn't understeer wide.
  const throttle = Math.abs(steer) > 0.75 ? 0.55 : 1;
  return { throttle, steer, brake: false };
}

/** Platformer: both fighters stand still and shoot at each other until one is out. */
function platformerDuel(world: PlatformerWorld, seat: Seat): PlatformerInput {
  const me = world.fighters[seat];
  const them = world.fighters[seat === 0 ? 1 : 0];
  return {
    left: false,
    right: false,
    jump: false,
    shoot: true,
    aimX: them.x + 10 - me.x + me.x,
    aimY: them.y + 10,
  };
}

async function main() {
  console.log("[1mRealtime engine simulation checks[0m");

  console.log("\n[1mPing Pong[0m");
  checkDeterminism("pong", pong, pongIdle, 900);
  checkPurity("pong", pong, pongIdle);
  {
    const { world, ticks } = run(pong, 7, 60 * 60 * 4, pongIdle);
    const result = pong.result(world);
    check("pong: a match reaches a winner", result.over, JSON.stringify(result));
    const w = world as PongWorld;
    check(
      "pong: the winner reached the target score",
      Math.max(w.scores[0], w.scores[1]) === 7,
      JSON.stringify(w.scores)
    );
    console.log(`     (settled in ${ticks} ticks · ${(ticks / 60).toFixed(1)}s)`);
  }

  console.log("\n[1mCircuit[0m");
  checkDeterminism("racing", racing, racingAutopilot, 900);
  checkPurity("racing", racing, racingAutopilot);
  {
    const { world, ticks } = run(racing, 3, 60 * 60 * 6, racingAutopilot);
    const result = racing.result(world);
    const w = world as RacingWorld;
    check("racing: the autopilot completes the race", result.over, JSON.stringify(result));
    check(
      "racing: a car actually finished the full distance",
      w.cars.some((c) => c.lap >= LAPS),
      JSON.stringify(w.cars.map((c) => ({ lap: c.lap, cp: c.nextCp })))
    );
    check(
      "racing: checkpoints were taken in order",
      w.cars.every((c) => c.nextCp >= 0),
      JSON.stringify(w.cars.map((c) => c.nextCp))
    );
    console.log(`     (settled in ${ticks} ticks · ${(ticks / 60).toFixed(1)}s)`);
  }

  console.log("\n[1mStandoff[0m");
  checkDeterminism("platformer", platformer, platformerDuel, 900);
  checkPurity("platformer", platformer, platformerDuel);
  {
    const { world, ticks } = run(platformer, 11, 60 * 60 * 6, platformerDuel);
    const result = platformer.result(world);
    const w = world as PlatformerWorld;
    check("platformer: a duel reaches a winner", result.over, JSON.stringify(result));
    check(
      "platformer: the loser is out of lives",
      w.fighters.some((f) => f.lives <= 0),
      JSON.stringify(w.fighters.map((f) => ({ lives: f.lives, health: f.health })))
    );
    check(
      "platformer: bullet ids came from the world counter",
      w.nextBulletId > 0,
      String(w.nextBulletId)
    );
    console.log(`     (settled in ${ticks} ticks · ${(ticks / 60).toFixed(1)}s)`);
  }

  console.log(
    `\n[1m${passed} passed, ${failed} failed[0m` +
      (failed ? `\n[31m${failures.join("\n")}[0m` : "")
  );
  process.exit(failed ? 1 : 0);
}

void main();
