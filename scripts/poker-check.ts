/**
 * Rules checks for poker: the hand evaluator against known orderings, and
 * thousands of complete games — random and bot-driven, two to four seats —
 * checking that chips are conserved, every move the bot makes is legal, no
 * seat ever sees another's cards, and every game ends.
 *
 *   pnpm poker
 */
import { bestScore, describeScore } from "../src/games/poker/cards";
import {
  applyPoker,
  botMove,
  createPoker,
  optionsFor,
  STARTING_STACK,
  viewPoker,
  type PokerAction,
  type PokerState,
} from "../src/games/poker/engine";

let passed = 0;
let failed = 0;
function check(label: string, ok: boolean, detail?: string) {
  if (ok) passed++;
  else {
    failed++;
    console.log(`  \x1b[31m✗\x1b[0m ${label}${detail ? ` — ${detail}` : ""}`);
  }
}

const card = (s: string): number => {
  const rank = "23456789TJQKA".indexOf(s[0]);
  const suit = "shdc".indexOf(s[1]);
  return rank * 4 + suit;
};
const hand = (s: string) => s.split(" ").map(card);
const score = (s: string) => bestScore(hand(s));

console.log("\x1b[1mEvaluator\x1b[0m");
const ladder = [
  ["high card", "As Kd 9h 7c 3s 2d 4h"],
  ["pair", "As Ad 9h 7c 3s 2d 4h"],
  ["two pair", "As Ad 9h 9c 3s 2d 4h"],
  ["trips", "As Ad Ah 9c 3s 2d 4h"],
  ["wheel straight", "As 2d 3h 4c 5s 9d Kh"],
  ["six-high straight", "2s 3d 4h 5c 6s 9d Kh"],
  ["flush", "As 9s 7s 4s 2s Kd Qh"],
  ["full house", "As Ad Ah 9c 9s 2d 4h"],
  ["quads", "As Ad Ah Ac 9s 2d 4h"],
  ["straight flush", "5s 6s 7s 8s 9s Ad Ah"],
] as const;
for (let i = 1; i < ladder.length; i++) {
  check(`${ladder[i][0]} beats ${ladder[i - 1][0]}`, score(ladder[i][1]) > score(ladder[i - 1][1]));
}
check("kicker decides a pair", score("As Ad Kh 7c 3s 2d 4h") > score("As Ad Qh 7c 3s 2d 4h"));
check("sixth card plays no part", score("As Ad Kh Qc Js 3d 2h") === score("Ah Ac Kd Qs Jd 5c 4s"));
check("board plays: a tie", score("2s 3d Ah Kh Qh Jh Th") === score("4c 5c Ah Kh Qh Jh Th"));
check("higher two pair wins", score("Ks Kd 2h 2c As 7d 8h") > score("Qs Qd Jh Jc As 7d 8h"));
check("full house ranks by the trips", score("3s 3d 3h 2c 2s 9d Th") > score("2s 2d 2h Ac As 9d Th"));
check("named", describeScore(score("As Ad Ah 9c 9s 2d 4h")) === "Full house");

console.log("\x1b[1mGames\x1b[0m");
function randomMove(state: PokerState, seat: number): PokerAction {
  const o = optionsFor(state, seat);
  const r = Math.random();
  if (r < 0.15) return { type: "fold" };
  if (o.canRaise && r < 0.45) {
    const to = o.minTo + Math.floor(Math.random() * (o.maxTo - o.minTo + 1));
    return { type: "raise", to: Math.random() < 0.2 ? o.maxTo : to };
  }
  return o.canCheck ? { type: "check" } : { type: "call" };
}

function seedWords(): number[] {
  return Array.from({ length: 1600 }, () => (Math.random() * 2 ** 32) >>> 0);
}

let games = 0;
let hands = 0;
let maxHands = 0;
for (const players of [2, 3, 4]) {
  for (const mode of ["random", "bot"] as const) {
    const count = mode === "bot" ? 40 : 600;
    for (let g = 0; g < count; g++) {
      let state = createPoker(g % players, players, seedWords());
      const total = STARTING_STACK * players;
      let steps = 0;
      let ok = true;
      while (state.winner === null && steps < 20000) {
        steps++;
        const seat = state.toAct;
        if (seat === null) {
          check("someone holds the action", false, `${players}p ${mode}`);
          ok = false;
          break;
        }
        // Nobody else's cards, ever.
        for (let v = 0; v < players; v++) {
          const view = viewPoker(state, v);
          const leak = view.holes.some((h, s) => s !== v && h.some((c) => c >= 0));
          if (leak || "deck" in view || "seeds" in view) {
            check("a view hides other hands", false);
            ok = false;
          }
        }
        const move = mode === "bot" && seat !== 0 ? botMove(state, seat)! : randomMove(state, seat);
        const out = applyPoker(state, seat, move);
        if (!out.ok) {
          check(`${mode} move is legal`, false, `${JSON.stringify(move)}: ${out.error}`);
          ok = false;
          break;
        }
        state = out.state;
        const inPlay =
          state.stacks.reduce((a, b) => a + b, 0) + state.totals.reduce((a, b) => a + b, 0);
        if (inPlay !== total) {
          check("chips are conserved", false, `${inPlay} vs ${total} at hand ${state.hand}`);
          ok = false;
          break;
        }
        if (state.stacks.some((s) => s < 0)) {
          check("no stack goes negative", false);
          ok = false;
          break;
        }
      }
      if (!ok) break;
      check(`${players}p ${mode} game ends`, state.winner !== null, `after ${steps} actions`);
      if (state.winner !== null) {
        check("the winner holds every chip", state.stacks[state.winner] === total);
      }
      games++;
      hands += state.hand;
      maxHands = Math.max(maxHands, state.hand);
    }
  }
}
console.log(`  ${games} games, ${hands} hands, longest ${maxHands} hands`);

// A short all-in raise must not reopen the betting.
{
  let s = createPoker(0, 3, seedWords());
  // Seat 0 is the button; 1 small blind, 2 big blind, 0 acts first.
  s = { ...s, stacks: [...s.stacks] };
  s.stacks[2] += 0;
  const a = applyPoker(s, 0, { type: "raise", to: 100 });
  check("opening raise accepted", a.ok);
  if (a.ok) {
    let t = a.state;
    // Seat 1 has only enough for a short raise.
    t = { ...t, stacks: [...t.stacks] };
    t.stacks[1] = 120 - t.bets[1];
    const b = applyPoker(t, 1, { type: "raise", to: 120 });
    check("a short all-in raise is allowed", b.ok, b.ok ? "" : b.error);
    if (b.ok) {
      const c = applyPoker(b.state, 2, { type: "call" });
      check("the next seat may call", c.ok);
      if (c.ok) {
        check("the original raiser is asked again", c.state.toAct === 0, String(c.state.toAct));
        const o = optionsFor(c.state, 0);
        check("but may only call or fold", !o.canRaise && o.callCost === 20, JSON.stringify(o));
      }
    }
  }
}

console.log(`\n\x1b[1m${passed} passed, ${failed} failed\x1b[0m`);
process.exit(failed ? 1 : 0);
