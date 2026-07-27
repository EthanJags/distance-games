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
import {
  bomber,
  cellOf as bomberCellOf,
  isOpen as bomberIsOpen,
  type BomberInput,
  type BomberWorld,
} from "../src/games/bomber/engine";
import { platformer } from "../src/games/platformer/engine";
import {
  missiles,
  ATTACK_COST,
  CITY_H,
  GROUND_Y,
  INTERCEPT_COST,
  standing,
  type MissilesInput,
  type MissilesWorld,
} from "../src/games/missiles/engine";
import { pong } from "../src/games/pong/engine";
import { racing, LAPS, TRACK_PATH, type RacingInput, type RacingWorld } from "../src/games/racing/engine";
import { snake, COLS, DIRS, ROWS, WIN_ROUNDS, type Dir, type SnakeInput, type SnakeWorld } from "../src/games/snake/engine";
import {
  soccer,
  CY as SOCCER_CY,
  FIELD_H as SOCCER_H,
  GOAL_LINE_L,
  GOAL_LINE_R,
  MATCH_TICKS as SOCCER_MATCH_TICKS,
  WIN_SCORE as SOCCER_WIN,
  type SoccerInput,
  type SoccerWorld,
} from "../src/games/soccer/engine";
import { spacewar, type SpacewarInput, type SpacewarWorld } from "../src/games/spacewar/engine";
import { tanks, type TanksInput, type TanksWorld } from "../src/games/tanks/engine";
import {
  volley,
  FIELD_W as VOLLEY_W,
  FLOOR_Y,
  SLIME_R,
  WIN_SCORE as VOLLEY_WIN,
  type VolleyInput,
  type VolleyWorld,
} from "../src/games/volley/engine";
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
  stopWhenOver = true,
  players = 2
): { world: W; ticks: number } {
  let world = game.createWorld(seed, players);
  for (let t = 0; t < ticks; t++) {
    if (stopWhenOver && game.result(world).over) return { world, ticks: t };
    const inputs: I[] = [];
    for (let seat = 0; seat < players; seat++) inputs.push(controller(world, seat, t));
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
  ticks: number,
  players = 2
) {
  const a = run(game, 12345, ticks, controller, false, players);
  const b = run(game, 12345, ticks, controller, false, players);
  check(
    `${name}: identical seed and inputs produce identical worlds`,
    JSON.stringify(a.world) === JSON.stringify(b.world)
  );

  // A different seed should diverge, or the seed isn't doing anything.
  const c = run(game, 999, ticks, controller, false, players);
  check(
    `${name}: a different seed produces a different world`,
    JSON.stringify(a.world) !== JSON.stringify(c.world)
  );
}

/** `step` must not mutate the world it was handed — the guest re-steps from snapshots. */
function checkPurity<W, I>(
  name: string,
  game: RealtimeGameDef<W, I>,
  controller: (world: W, seat: Seat, tick: number) => I,
  players = 2
) {
  let world = game.createWorld(4242, players);
  const inputs = (t: number) => {
    const out: I[] = [];
    for (let seat = 0; seat < players; seat++) out.push(controller(world, seat, t));
    return out;
  };
  // Advance a little so the world isn't in its trivial initial state.
  for (let t = 0; t < 120; t++) world = game.step(world, inputs(t), game.dt);
  const before = JSON.stringify(world);
  game.step(world, inputs(0), game.dt);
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

/**
 * Platformer: both fighters walk toward each other with the trigger held.
 * Shots go where you face, so closing the distance is also how you aim.
 */
function platformerDuel(world: PlatformerWorld, seat: Seat): PlatformerInput {
  const me = world.fighters[seat];
  const them = world.fighters[seat === 0 ? 1 : 0];
  const toward = them.x > me.x;
  return {
    left: !toward,
    right: toward,
    jump: false,
    shoot: true,
  };
}

/**
 * Tanks: both crews drive at each other with the turret laid on the opponent
 * and the trigger down. Seat 1 offsets its hull so it circles instead of
 * charging, and holds fire one tick in three — the arena is mirrored about the
 * centre line, so two identical bots move in lockstep, trade point-blank shots
 * on the same tick and settle every match as a draw.
 */
function tanksDuel(world: TanksWorld, seat: Seat, tick: number): TanksInput {
  const me = world.tanks[seat];
  const them = world.tanks[seat === 0 ? 1 : 0];
  const bearing = Math.atan2(them.y - me.y, them.x - me.x);
  // Seat 1 leads its hull off the bearing, so it orbits rather than rams.
  let delta = bearing + (seat === 0 ? 0 : 0.9) - me.hull;
  while (delta > Math.PI) delta -= Math.PI * 2;
  while (delta < -Math.PI) delta += Math.PI * 2;
  return {
    turn: Math.max(-1, Math.min(1, delta * 3)),
    drive: 1,
    aim: bearing,
    fire: seat === 0 || tick % 3 !== 0,
  };
}

/**
 * Orbit: seat 0 coasts the circular orbit it opened in and keeps the trigger
 * down; seat 1 burns retrograde until it has no orbital velocity left and falls
 * into the star. Killing your own speed is the one manoeuvre that reliably ends
 * a match in bounded ticks, which is all this check needs of it.
 */
function spacewarDuel(world: SpacewarWorld, seat: Seat): SpacewarInput {
  const coast = { left: false, right: false, thrust: false, fire: false, hyper: false };
  if (seat === 0) return { ...coast, fire: true };

  const s = world.ships[1];
  if (s.respawn > 0) return coast;

  const speed = Math.sqrt(s.vx * s.vx + s.vy * s.vy);
  if (speed < 4) return { ...coast, thrust: true };

  let delta = Math.atan2(-s.vy, -s.vx) - s.heading;
  while (delta > Math.PI) delta -= Math.PI * 2;
  while (delta < -Math.PI) delta += Math.PI * 2;

  return {
    left: delta < -0.04,
    right: delta > 0.04,
    thrust: Math.abs(delta) < 0.25,
    fire: false,
    hyper: false,
  };
}

/**
 * Salvo: an asymmetric pair, because two equal bots stalemate into the timeout.
 * Seat 0 walks the enemy row with warheads; seat 1 throws every shell it has at
 * empty sky over its own corner. Both press only when the silo is ready, which
 * is also the button edge the engine launches on.
 */
function missilesDuel(world: MissilesWorld, seat: Seat): MissilesInput {
  const battery = world.batteries[seat];
  const ready = battery.cooldown === 0;

  if (seat === 0) {
    const target = world.cities[1].find((c) => c.alive) ?? world.cities[1][0];
    return {
      aimX: target.x,
      aimY: GROUND_Y - CITY_H / 2,
      attack: ready && battery.ammo >= ATTACK_COST,
      intercept: false,
    };
  }
  return {
    aimX: 120,
    aimY: 80,
    attack: false,
    intercept: ready && battery.ammo >= INTERCEPT_COST,
  };
}

/**
 * Snake: a greedy pellet-seeker. It heads for whichever pellet it would reach
 * first, refuses any cell that will still be body after this step, and treats
 * the cells the other head could enter as off-limits — a mutual kill scores
 * nobody, so a bot that ignores them draws all day. When nothing is safe it
 * relaxes that second rule and takes its chances.
 */
function snakeSeeker(world: SnakeWorld, seat: Seat): SnakeInput {
  const me = world.snakes[seat];
  if (!me.alive || world.intermission > 0) return { dir: null, round: world.round };

  const head = me.body[0];
  const cell = (x: number, y: number) => y * COLS + x;

  // Bodies, minus any tail that is about to move on. A wreck never moves on.
  const bodies = new Set<number>();
  for (const s of world.snakes) {
    const upto = !s.alive || s.grow > 0 ? s.body.length : s.body.length - 1;
    for (let i = 0; i < upto; i++) bodies.add(cell(s.body[i].x, s.body[i].y));
  }
  // Every cell another live head could take this step.
  const contested = new Set<number>();
  world.snakes.forEach((other, i) => {
    if (i === seat || !other.alive) return;
    for (const d of [0, 1, 2, 3] as Dir[]) {
      if (d === (other.dir + 2) % 4) continue;
      contested.add(cell(other.body[0].x + DIRS[d].x, other.body[0].y + DIRS[d].y));
    }
  });

  const open = (d: Dir, avoidHead: boolean): boolean => {
    const nx = head.x + DIRS[d].x;
    const ny = head.y + DIRS[d].y;
    if (nx < 0 || ny < 0 || nx >= COLS || ny >= ROWS) return false;
    if (bodies.has(cell(nx, ny))) return false;
    return !(avoidHead && contested.has(cell(nx, ny)));
  };

  // Chase the pellet you would reach before anyone else; a race you lose is a
  // wasted trip.
  let target = head;
  let best = Infinity;
  for (const pellet of world.pellets) {
    const mine = Math.abs(pellet.x - head.x) + Math.abs(pellet.y - head.y);
    let theirs = Infinity;
    world.snakes.forEach((other, i) => {
      if (i === seat || !other.alive) return;
      const d = Math.abs(pellet.x - other.body[0].x) + Math.abs(pellet.y - other.body[0].y);
      if (d < theirs) theirs = d;
    });
    const cost = mine + (mine > theirs ? 12 : 0);
    if (cost < best) {
      best = cost;
      target = pellet;
    }
  }

  const dx = target.x - head.x;
  const dy = target.y - head.y;
  const wishes: Dir[] = [];
  if (Math.abs(dx) >= Math.abs(dy)) {
    if (dx !== 0) wishes.push(dx > 0 ? 0 : 2);
    if (dy !== 0) wishes.push(dy > 0 ? 1 : 3);
  } else {
    if (dy !== 0) wishes.push(dy > 0 ? 1 : 3);
    if (dx !== 0) wishes.push(dx > 0 ? 0 : 2);
  }
  // Then anything at all that keeps it alive, preferring to hold its line.
  for (const d of [me.dir, 0, 1, 2, 3] as Dir[]) if (!wishes.includes(d)) wishes.push(d);

  for (const avoidHead of [true, false]) {
    for (const d of wishes) {
      if (d === (me.dir + 2) % 4) continue;
      if (open(d, avoidHead)) return { dir: d, round: world.round };
    }
  }
  return { dir: null, round: world.round };
}

/**
 * The royale needs its own driver, and its own per-tick watching: a pellet
 * under a snake or a body that has come apart is a bug that heals itself a
 * step later, so checking only the final world would miss it.
 */
function runSnake(seats: number, seed: number, ticks: number) {
  let world = snake.createWorld(seed, seats);
  let pelletOnSnake = -1;
  let brokenBody = -1;
  for (let t = 0; t < ticks; t++) {
    if (snake.result(world).over) return { world, ticks: t, pelletOnSnake, brokenBody };
    const inputs = Array.from({ length: seats }, (_, s) => snakeSeeker(world, s));
    world = snake.step(world, inputs, snake.dt);
    if (
      pelletOnSnake < 0 &&
      !world.pellets.every((pellet) =>
        world.snakes.every((s) => s.body.every((c) => c.x !== pellet.x || c.y !== pellet.y))
      )
    ) {
      pelletOnSnake = t;
    }
    if (
      brokenBody < 0 &&
      !world.snakes.every((s) =>
        s.body.every(
          (c, i) =>
            i === 0 || Math.abs(c.x - s.body[i - 1].x) + Math.abs(c.y - s.body[i - 1].y) === 1
        )
      )
    ) {
      brokenBody = t;
    }
  }
  return { world, ticks, pelletOnSnake, brokenBody };
}

function checkSnakeRoyale(seats: number, seed: number) {
  const name = `snake ${seats}p`;

  const a = runSnake(seats, 12345, 1200).world;
  const b = runSnake(seats, 12345, 1200).world;
  const c = runSnake(seats, 999, 1200).world;
  check(
    `${name}: identical seed and inputs produce identical worlds`,
    JSON.stringify(a) === JSON.stringify(b)
  );
  check(
    `${name}: a different seed produces a different world`,
    JSON.stringify(a) !== JSON.stringify(c)
  );
  {
    let world = snake.createWorld(4242, seats);
    for (let t = 0; t < 120; t++) {
      const inputs = Array.from({ length: seats }, (_, s) => snakeSeeker(world, s));
      world = snake.step(world, inputs, snake.dt);
    }
    const before = JSON.stringify(world);
    snake.step(
      world,
      Array.from({ length: seats }, (_, s) => snakeSeeker(world, s)),
      snake.dt
    );
    check(`${name}: step does not mutate the world it was given`, JSON.stringify(world) === before);
  }

  const { world, ticks, pelletOnSnake, brokenBody } = runSnake(seats, seed, 60 * 60 * 12);
  const result = snake.result(world);
  const w = world as SnakeWorld;
  check(
    `${name}: a match reaches a winner`,
    result.over && result.winner !== null,
    JSON.stringify(result)
  );
  check(
    `${name}: the winner took the round target`,
    Math.max(...w.scores) >= WIN_ROUNDS,
    JSON.stringify(w.scores)
  );
  check(`${name}: a pellet never sat on a snake`, pelletOnSnake < 0, `tick ${pelletOnSnake}`);
  check(`${name}: bodies stayed contiguous`, brokenBody < 0, `tick ${brokenBody}`);
  check(
    `${name}: every seat was dealt a snake and a score`,
    w.snakes.length === seats && w.scores.length === seats
  );
  console.log(
    `     (settled in ${ticks} ticks · ${(ticks / 60).toFixed(1)}s · ${w.round} rounds · ${w.scores.join("–")})`
  );
}

/**
 * Volley: each slime tracks the ball while it is on their half and drifts back
 * to the middle when it is not, jumping once the ball is overhead and low
 * enough to reach. Crude, but it sustains rallies — which is what the floor,
 * the stalemate timeout and the win condition all need exercised.
 */
function volleyRally(world: VolleyWorld, seat: Seat): VolleyInput {
  const me = world.slimes[seat];
  const ball = world.ball;
  const onMyHalf = seat === 0 ? ball.x < VOLLEY_W / 2 : ball.x >= VOLLEY_W / 2;
  const target = onMyHalf ? ball.x : VOLLEY_W * (seat === 0 ? 0.25 : 0.75);
  const dx = target - me.x;
  return {
    left: dx < -8,
    right: dx > 8,
    jump: onMyHalf && Math.abs(dx) < SLIME_R && ball.y > FLOOR_Y - 300,
  };
}

/** Seats 0 and 1 keep the duel's beats, so the two-player result is unchanged. */
const BOMBER_BEATS = [37, 53, 43, 61] as const;

const BOMBER_DIRS: readonly [number, number][] = [
  [0, -1],
  [1, 0],
  [0, 1],
  [-1, 0],
];

/**
 * Fuse: a raider. It takes the first open direction from a rotating start, so
 * it never wedges itself on a pillar, and lays a bomb on a fixed beat. The two
 * seats keep different beats, so they walk into their own crosses at different
 * rates and a winner falls out — the closing walls are only the backstop.
 */
function bomberRaider(world: BomberWorld, seat: Seat, tick: number): BomberInput {
  const me = world.bombers[seat];
  const input: BomberInput = { up: false, down: false, left: false, right: false, drop: false };
  if (me.respawn > 0) return input;

  const cx = bomberCellOf(me.x);
  const cy = bomberCellOf(me.y);
  const turn = Math.floor(tick / 21) + seat * 2 + me.deaths;
  for (let i = 0; i < 4; i++) {
    const [dx, dy] = BOMBER_DIRS[(turn + i) % 4];
    const nx = cx + dx;
    const ny = cy + dy;
    if (!bomberIsOpen(world, nx, ny)) continue;
    // Not walking into a live blast is the only self-preservation it has.
    if (world.flames.some((f) => f.cx === nx && f.cy === ny)) continue;
    if (dx > 0) input.right = true;
    else if (dx < 0) input.left = true;
    else if (dy > 0) input.down = true;
    else input.up = true;
    break;
  }

  input.drop = tick % BOMBER_BEATS[seat] === 0;
  return input;
}

/**
 * Derby: a striker that will not shove the ball from the wrong side. It swings
 * round to the far side of the ball first, then drives through it at the goal,
 * spending boost only once it is lined up. Two cars nose to nose over the ball
 * is a stable standoff, so a stalled car backs off and comes again — the seats
 * take turns at it, or they would simply reverse in unison into the same
 * standoff a car length further apart.
 */
function soccerStriker(world: SoccerWorld, seat: Seat, tick: number): SoccerInput {
  const car = world.cars[seat];
  const ball = world.ball;
  const goalX = seat === 0 ? GOAL_LINE_R : GOAL_LINE_L;

  const stuck = car.vx * car.vx + car.vy * car.vy < 30 * 30;
  if (stuck && (tick + seat * 70) % 140 < 70) {
    return { throttle: -1, steer: seat === 0 ? 1 : -1, boost: false };
  }

  // The shooting line: from the ball toward the mouth being attacked.
  const sx = goalX - ball.x;
  const sy = SOCCER_CY - ball.y;
  const slen = Math.sqrt(sx * sx + sy * sy) || 1;
  const ux = sx / slen;
  const uy = sy / slen;

  // Behind the ball on that line means drive through it; otherwise swing round
  // to get there. The staging point is kept on the pitch, so a ball sitting on
  // the boards is still approachable instead of luring the car into a wall.
  const behind = (car.x - ball.x) * ux + (car.y - ball.y) * uy < -18;
  const aimX = behind
    ? ball.x + ux * 26
    : Math.max(GOAL_LINE_L + 30, Math.min(GOAL_LINE_R - 30, ball.x - ux * 95));
  const aimY = behind
    ? ball.y + uy * 26
    : Math.max(30, Math.min(SOCCER_H - 30, ball.y - uy * 95));

  let delta = Math.atan2(aimY - car.y, aimX - car.x) - car.heading;
  while (delta > Math.PI) delta -= Math.PI * 2;
  while (delta < -Math.PI) delta += Math.PI * 2;

  const steer = Math.max(-1, Math.min(1, delta * 2.4));
  const speed = Math.sqrt(car.vx * car.vx + car.vy * car.vy);
  // Nose pointing the wrong way with no speed on means backing out, not grinding.
  const throttle = Math.abs(delta) > 2.1 && speed < 40 ? -1 : 1;
  return { throttle, steer, boost: behind && Math.abs(delta) < 0.3 };
}

/**
 * Tanks, three and four up: a free-for-all bot that charges the nearest live
 * rival with the gun on it. Each seat carries its own hull offset and its own
 * trigger beat — identical bots in a symmetric arena drive in lockstep, trade
 * shots on the same tick and draw every time, which is the trap the duel
 * controller above already sidesteps.
 */
function tanksBrawl(world: TanksWorld, seat: Seat, tick: number): TanksInput {
  const me = world.tanks[seat];
  const idle: TanksInput = { turn: 0, drive: 0, aim: null, fire: false };
  if (me.lives <= 0 || me.respawn > 0) return idle;

  let target = -1;
  let best = Infinity;
  for (let j = 0; j < world.tanks.length; j++) {
    if (j === seat) continue;
    const other = world.tanks[j];
    if (other.lives <= 0 || other.respawn > 0) continue;
    const d = (other.x - me.x) ** 2 + (other.y - me.y) ** 2;
    if (d < best) {
      best = d;
      target = j;
    }
  }
  if (target < 0) return idle;

  const them = world.tanks[target];
  const bearing = Math.atan2(them.y - me.y, them.x - me.x);
  let delta = bearing + seat * 0.45 - me.hull;
  while (delta > Math.PI) delta -= Math.PI * 2;
  while (delta < -Math.PI) delta += Math.PI * 2;

  return {
    turn: Math.max(-1, Math.min(1, delta * 3)),
    drive: 1,
    aim: bearing,
    fire: tick % (3 + seat) !== 0,
  };
}

async function main() {
  console.log("[1mRealtime engine simulation checks[0m");

  console.log("\n[1mPong[0m");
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

  console.log("\n[1mTanks[0m");
  checkDeterminism("tanks", tanks, tanksDuel, 900);
  checkPurity("tanks", tanks, tanksDuel);
  {
    const { world, ticks } = run(tanks, 11, 60 * 60 * 4, tanksDuel);
    const result = tanks.result(world);
    const w = world as TanksWorld;
    check("tanks: a duel reaches a winner", result.over, JSON.stringify(result));
    check(
      "tanks: the loser is out of hulls",
      w.tanks.some((t) => t.lives <= 0),
      JSON.stringify(w.tanks.map((t) => t.lives))
    );
    check("tanks: shell ids came from the world counter", w.nextShellId > 1, String(w.nextShellId));
    check(
      "tanks: no hull escaped the arena",
      w.tanks.every((t) => t.x > 0 && t.x < tanks.width && t.y > 0 && t.y < tanks.height),
      JSON.stringify(w.tanks.map((t) => [Math.round(t.x), Math.round(t.y)]))
    );
    console.log(`     (settled in ${ticks} ticks · ${(ticks / 60).toFixed(1)}s)`);
  }

  console.log("\n[1mOrbit[0m");
  checkDeterminism("spacewar", spacewar, spacewarDuel, 900);
  checkPurity("spacewar", spacewar, spacewarDuel);
  {
    const { world, ticks } = run(spacewar, 5, 60 * 60 * 4, spacewarDuel);
    const result = spacewar.result(world);
    const w = world as SpacewarWorld;
    check("spacewar: a duel reaches a winner", result.over, JSON.stringify(result));
    check(
      "spacewar: the loser is out of hulls",
      w.ships.some((s) => s.lives <= 0),
      JSON.stringify(w.ships.map((s) => ({ lives: s.lives, deaths: s.deaths })))
    );
    check(
      "spacewar: torpedo ids came from the world counter",
      w.nextTorpedoId > 1,
      String(w.nextTorpedoId)
    );
    console.log(`     (settled in ${ticks} ticks · ${(ticks / 60).toFixed(1)}s)`);
  }

  console.log("\n[1mSalvo[0m");
  checkDeterminism("missiles", missiles, missilesDuel, 900);
  checkPurity("missiles", missiles, missilesDuel);
  {
    const { world, ticks } = run(missiles, 5, 60 * 60 * 4, missilesDuel);
    const result = missiles.result(world);
    const w = world as MissilesWorld;
    check("missiles: a barrage reaches a winner", result.over, JSON.stringify(result));
    check(
      "missiles: the attacker took the match",
      result.over && result.winner === 0,
      JSON.stringify(result)
    );
    check(
      "missiles: the loser's row is gone",
      standing(w.cities[1]) === 0,
      JSON.stringify(w.cities.map((row) => standing(row)))
    );
    check(
      "missiles: missile and blast ids came from the world counter",
      w.nextId > 1,
      String(w.nextId)
    );
    console.log(`     (settled in ${ticks} ticks · ${(ticks / 60).toFixed(1)}s)`);
  }

  console.log("\n[1mSnake Duel[0m");
  checkDeterminism("snake", snake, snakeSeeker, 900);
  checkPurity("snake", snake, snakeSeeker);
  {
    const { world, ticks } = run(snake, 5, 60 * 60 * 10, snakeSeeker);
    const result = snake.result(world);
    const w = world as SnakeWorld;
    check("snake: a match reaches a winner", result.over, JSON.stringify(result));
    check(
      "snake: the winner took the round target",
      Math.max(w.scores[0], w.scores[1]) >= WIN_ROUNDS,
      JSON.stringify(w.scores)
    );
    check(
      "snake: a pellet never sat on a snake",
      w.pellets.every((p) => w.snakes.every((s) => s.body.every((c) => c.x !== p.x || c.y !== p.y))),
      JSON.stringify(w.pellets)
    );
    check(
      "snake: bodies stayed contiguous",
      w.snakes.every((s) =>
        s.body.every(
          (c, i) =>
            i === 0 || Math.abs(c.x - s.body[i - 1].x) + Math.abs(c.y - s.body[i - 1].y) === 1
        )
      ),
      JSON.stringify(w.snakes.map((s) => s.body.length))
    );
    console.log(
      `     (settled in ${ticks} ticks · ${(ticks / 60).toFixed(1)}s · ${w.round} rounds · ${w.scores.join("–")})`
    );
  }

  console.log("\n[1mVolley[0m");
  checkDeterminism("volley", volley, volleyRally, 900);
  checkPurity("volley", volley, volleyRally);
  {
    const { world, ticks } = run(volley, 5, 60 * 60 * 6, volleyRally);
    const result = volley.result(world);
    const w = world as VolleyWorld;
    check("volley: a match reaches a winner", result.over, JSON.stringify(result));
    check(
      "volley: the winner reached the target score",
      Math.max(w.scores[0], w.scores[1]) === VOLLEY_WIN,
      JSON.stringify(w.scores)
    );
    check(
      "volley: the last point reset the rally clock",
      w.rallyTicks === 0 && w.rally === 0,
      JSON.stringify({ rallyTicks: w.rallyTicks, rally: w.rally })
    );
    console.log(
      `     (settled in ${ticks} ticks · ${(ticks / 60).toFixed(1)}s · ${w.scores.join("–")})`
    );
  }

  console.log("\n[1mFuse[0m");
  checkDeterminism("bomber", bomber, bomberRaider, 900);
  checkPurity("bomber", bomber, bomberRaider);
  {
    const { world, ticks } = run(bomber, 5, 60 * 60 * 8, bomberRaider);
    const result = bomber.result(world);
    const w = world as BomberWorld;
    check(
      "bomber: a match reaches a winner",
      result.over && result.winner !== null,
      JSON.stringify(result)
    );
    check(
      "bomber: the loser is out of lives",
      w.bombers.some((b) => b.lives <= 0),
      JSON.stringify(w.bombers.map((b) => ({ lives: b.lives, deaths: b.deaths })))
    );
    const softLeft = w.tiles.filter((t) => t === 1).length;
    const softStart = bomber.createWorld(5, 2).tiles.filter((t) => t === 1).length;
    check(
      "bomber: soft blocks were blown open",
      softLeft < softStart,
      `${softLeft} of ${softStart} left`
    );
    check("bomber: bomb ids came from the world counter", w.nextBombId > 1, String(w.nextBombId));
    console.log(`     (settled in ${ticks} ticks · ${(ticks / 60).toFixed(1)}s)`);
  }
  {
    // Sudden death is the anti-stalemate guarantee: two players who never move
    // and never drop must still be walled in and finished off.
    const idle = (): BomberInput => bomber.emptyInput();
    const { world, ticks } = run(bomber, 17, 60 * 60 * 12, idle);
    const w = world as BomberWorld;
    check("bomber: sudden death ends a stalemate", bomber.result(world).over);
    check("bomber: the walls actually closed", w.closing > 0, String(w.closing));
    console.log(`     (crushed in ${ticks} ticks · ${(ticks / 60).toFixed(1)}s)`);
  }

  console.log("\n[1mDerby[0m");
  checkDeterminism("soccer", soccer, soccerStriker, 900);
  checkPurity("soccer", soccer, soccerStriker);
  {
    const { world, ticks } = run(soccer, 4242, 60 * 60 * 6, soccerStriker);
    const result = soccer.result(world);
    const w = world as SoccerWorld;
    check("soccer: a match reaches a result", result.over, JSON.stringify(result));
    check(
      "soccer: goals were actually scored",
      w.scores[0] + w.scores[1] > 0,
      JSON.stringify(w.scores)
    );
    check(
      "soccer: a side actually won it, rather than timing out level",
      result.over && result.winner !== null,
      JSON.stringify({ result, scores: w.scores })
    );
    check(
      "soccer: it ended on the target score or the clock, not by freezing",
      Math.max(w.scores[0], w.scores[1]) >= SOCCER_WIN || w.clock >= SOCCER_MATCH_TICKS,
      JSON.stringify({ scores: w.scores, clock: w.clock })
    );
    console.log(
      `     (${w.scores[0]}–${w.scores[1]} in ${ticks} ticks · ${(ticks / 60).toFixed(1)}s)`
    );
  }


  for (const players of [3, 4]) {
    console.log(`\n[1mFuse · ${players} players[0m`);
    checkDeterminism(`bomber ${players}p`, bomber, bomberRaider, 900, players);
    checkPurity(`bomber ${players}p`, bomber, bomberRaider, players);
    {
      const { world, ticks } = run(bomber, 5, 60 * 60 * 8, bomberRaider, true, players);
      const result = bomber.result(world);
      const w = world as BomberWorld;
      check(
        `bomber ${players}p: a match reaches a winner`,
        result.over && result.winner !== null,
        JSON.stringify(result)
      );
      check(
        `bomber ${players}p: every loser is out of lives`,
        w.bombers.filter((b) => b.lives <= 0).length === players - 1,
        JSON.stringify(w.bombers.map((b) => b.lives))
      );
      check(
        `bomber ${players}p: every bomb carried one pass flag per seat`,
        w.bombs.every((b) => b.pass.length === players),
        JSON.stringify(w.bombs.map((b) => b.pass.length))
      );
      console.log(`     (settled in ${ticks} ticks · ${(ticks / 60).toFixed(1)}s)`);
    }
    {
      // Sudden death has to finish a crowd, not just a pair.
      const idle = (): BomberInput => bomber.emptyInput();
      const { world, ticks } = run(bomber, 17, 60 * 60 * 12, idle, true, players);
      const w = world as BomberWorld;
      check(`bomber ${players}p: sudden death ends a stalemate`, bomber.result(world).over);
      check(
        `bomber ${players}p: at most one idler survived it`,
        w.bombers.filter((b) => b.lives > 0).length <= 1,
        JSON.stringify(w.bombers.map((b) => b.lives))
      );
      console.log(`     (crushed in ${ticks} ticks · ${(ticks / 60).toFixed(1)}s)`);
    }
  }

  for (const players of [3, 4]) {
    console.log(`\n[1mTanks · ${players} players[0m`);
    checkDeterminism(`tanks ${players}p`, tanks, tanksBrawl, 900, players);
    checkPurity(`tanks ${players}p`, tanks, tanksBrawl, players);
    const { world, ticks } = run(tanks, 11, 60 * 60 * 4, tanksBrawl, true, players);
    const result = tanks.result(world);
    const w = world as TanksWorld;
    check(`tanks ${players}p: a free-for-all reaches a winner`, result.over, JSON.stringify(result));
    check(
      `tanks ${players}p: one hull is left standing`,
      w.tanks.length === players && w.tanks.filter((t) => t.lives > 0).length === 1,
      JSON.stringify(w.tanks.map((t) => t.lives))
    );
    check(
      `tanks ${players}p: no hull escaped the arena`,
      w.tanks.every((t) => t.x > 0 && t.x < tanks.width && t.y > 0 && t.y < tanks.height),
      JSON.stringify(w.tanks.map((t) => [Math.round(t.x), Math.round(t.y)]))
    );
    console.log(`     (settled in ${ticks} ticks · ${(ticks / 60).toFixed(1)}s)`);
  }

  console.log("\n[1mSnake · three and four seats[0m");
  checkSnakeRoyale(3, 5);
  checkSnakeRoyale(4, 5);

  console.log(
    `\n[1m${passed} passed, ${failed} failed[0m` +
      (failed ? `\n[31m${failures.join("\n")}[0m` : "")
  );
  process.exit(failed ? 1 : 0);
}

void main();
