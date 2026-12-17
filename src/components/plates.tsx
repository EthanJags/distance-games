/*
  Plates — one geometric composition per game, plus the landing hero.

  These are the illustrations of the system. They are drawn, not generated:
  Bauhaus imagery is circle, square, triangle and rule, so vector primitives in
  the five palette colours are the honest medium. Each plate abstracts what its
  game actually *does* — gravity and stacking, a lattice being enclosed, a grid
  being searched — rather than depicting a screenshot of it.

  Every plate is a 160x90 field that bleeds off its own edges, so a card reads
  as a window onto a larger composition.
*/

const INK = "var(--ink)";
const PAPER = "var(--paper)";
const RED = "var(--p0)";
const BLUE = "var(--p1)";
const YELLOW = "var(--accent)";

function Plate({ children }: { children: React.ReactNode }) {
  return (
    <svg
      viewBox="0 0 160 90"
      aria-hidden
      className="block w-full"
      style={{ backgroundColor: "var(--card)" }}
    >
      {children}
    </svg>
  );
}

/**
 * Connect Four — gravity. A black field of holes, two colours settled at the
 * bottom, and one disc still in the air. It drops when the card is hovered.
 */
function Connect4Plate() {
  // Same chart the board itself draws: paper cells with the black rule showing
  // through the gaps, and discs for both seats — so the card is a picture of
  // the real game, not a lookalike.
  const cols = [34, 57, 80, 103];
  const rows = [22, 45, 68];
  const CELL = 21;
  // Top row down. 0 = seat 0 (red), 1 = seat 1 (blue), null = empty.
  const filled: (0 | 1 | null)[][] = [
    [null, null, null, null],
    [1, 0, null, null],
    [0, 1, 0, null],
  ];

  function Token({ seat, x, y }: { seat: 0 | 1; x: number; y: number }) {
    return (
      <circle cx={x + CELL / 2} cy={y + CELL / 2} r="6.5" fill={seat === 1 ? BLUE : RED} />
    );
  }

  return (
    <Plate>
      <rect x="6" y="8" width="16" height="16" fill={YELLOW} />

      {/* The ink field. Cells are inset 2px, so the field reads as the rules. */}
      <rect x="32" y="20" width="94" height="76" fill={INK} />
      {rows.map((y, r) =>
        cols.map((x, c) => (
          <g key={`${r}-${c}`}>
            <rect x={x} y={y} width={CELL} height={CELL} fill={PAPER} />
            {filled[r][c] !== null ? <Token seat={filled[r][c]!} x={x} y={y} /> : null}
          </g>
        )),
      )}

      {/* The disc in the air. Column four is the empty one it is aimed at. */}
      <circle
        cx={cols[3] + CELL / 2}
        cy="8"
        r="6.5"
        fill={RED}
        className="transition-transform duration-500 ease-in group-hover:translate-y-[71px]"
      />

      {/* Counterweight to the yellow square. */}
      <circle cx="152" cy="52" r="11" fill={BLUE} />
    </Plate>
  );
}

/**
 * Dots & Boxes — enclosure. A lattice, a few edges claimed, two boxes shut.
 * The yellow edge is the one still open: the move the game is asking for.
 */
function DotsPlate() {
  const xs = [25, 55, 85, 115, 145];
  const ys = [15, 45, 75];

  return (
    <Plate>
      {/* Claimed boxes sit under everything. A box is a box for both seats —
          colour is what says whose it is. */}
      <rect x="25" y="15" width="30" height="30" fill={RED} />
      <rect x="85" y="45" width="30" height="30" fill={BLUE} />

      {/* Faint lattice — every edge that could still be drawn. */}
      {ys.map((y) =>
        xs.slice(0, -1).map((x) => (
          <rect key={`h${x}-${y}`} x={x} y={y - 1.5} width="30" height="3" fill="var(--faint)" />
        )),
      )}
      {xs.map((x) =>
        ys.slice(0, -1).map((y) => (
          <rect key={`v${x}-${y}`} x={x - 1.5} y={y} width="3" height="30" fill="var(--faint)" />
        )),
      )}

      {/* Drawn edges. */}
      <rect x="25" y="12" width="30" height="6" fill={RED} />
      <rect x="25" y="42" width="30" height="6" fill={RED} />
      <rect x="22" y="15" width="6" height="30" fill={RED} />
      <rect x="52" y="15" width="6" height="30" fill={RED} />

      <rect x="85" y="42" width="30" height="6" fill={BLUE} />
      <rect x="85" y="72" width="30" height="6" fill={BLUE} />
      <rect x="82" y="45" width="6" height="30" fill={BLUE} />
      <rect x="112" y="45" width="6" height="30" fill={BLUE} />

      {/* The open edge, in the colour of every affordance in this product. */}
      <rect
        x="55"
        y="72"
        width="30"
        height="6"
        fill={YELLOW}
        className="origin-center transition-transform duration-300 group-hover:scale-x-110"
      />

      {xs.map((x) => ys.map((y) => <circle key={`d${x}-${y}`} cx={x} cy={y} r="3.5" fill={INK} />))}
    </Plate>
  );
}

/**
 * Battleship — the search. A chart, two hulls, hits struck through in black,
 * and the reticle hunting for the third.
 */
/* Chart geometry, at module scope so the marks below aren't rebuilt per render. */
const BS_CELL = 26;
const BS_X0 = 17;
const BS_Y0 = 6;
const bsCx = (c: number) => BS_X0 + c * BS_CELL + BS_CELL / 2;
const bsCy = (r: number) => BS_Y0 + r * BS_CELL + BS_CELL / 2;

/** A hit, struck through in black. Damage is never red — red is seat 0. */
function Strike({ c, r }: { c: number; r: number }) {
  const x = bsCx(c);
  const y = bsCy(r);
  const d = 7;
  return (
    <g stroke={INK} strokeWidth="3.5" strokeLinecap="square">
      <line x1={x - d} y1={y - d} x2={x + d} y2={y + d} />
      <line x1={x + d} y1={y - d} x2={x - d} y2={y + d} />
    </g>
  );
}

function BattleshipPlate() {
  const cells = BS_CELL;
  const x0 = BS_X0;
  const y0 = BS_Y0;
  const lines = [];
  for (let c = 0; c <= 5; c++) {
    lines.push(
      <rect key={`v${c}`} x={x0 + c * cells - 0.5} y={y0} width="1" height={cells * 3} fill={INK} />,
    );
  }
  for (let r = 0; r <= 3; r++) {
    lines.push(
      <rect key={`h${r}`} x={x0} y={y0 + r * cells - 0.5} width={cells * 5} height="1" fill={INK} />,
    );
  }

  const cx = bsCx;
  const cy = bsCy;

  return (
    <Plate>
      {/* Hulls: a blue three across, a red two down. */}
      <rect x={x0 + cells * 1 + 5} y={cy(0) - 6} width={cells * 3 - 10} height="12" fill={BLUE} />
      <rect x={cx(0) - 6} y={y0 + cells * 1 + 5} width="12" height={cells * 2 - 10} fill={RED} />
      {lines}
      <Strike c={2} r={0} />
      <Strike c={0} r={2} />
      {/* The reticle. It is looking at empty water. */}
      <circle
        cx={cx(3)}
        cy={cy(2)}
        r="15"
        fill="none"
        stroke={YELLOW}
        strokeWidth="4"
        className="origin-center transition-transform duration-300 group-hover:scale-110"
      />
      <rect x={cx(3) - 1.5} y={cy(2) - 22} width="3" height="10" fill={YELLOW} />
      <rect x={cx(3) - 1.5} y={cy(2) + 12} width="3" height="10" fill={YELLOW} />
    </Plate>
  );
}

/**
 * Pong — the angle. The rally that arrived is a hairline; the rally that leaves
 * is yellow and twice as steep, because it was taken off the tip of the paddle.
 */
function PongPlate() {
  const dashes = [2, 14, 26, 38, 50, 62, 74];

  return (
    <Plate>
      {dashes.map((y) => (
        <rect key={y} x="78.5" y={y} width="3" height="7" fill="var(--faint)" />
      ))}

      {/* Both paddles run off an edge: the table is longer than the card. */}
      <rect x="4" y="44" width="8" height="50" fill={RED} />
      <rect x="148" y="-6" width="8" height="44" fill={BLUE} />

      {/* Where it came from, and — off the tip, at 12,60 — where it goes. */}
      <path d="M 148 22 L 12 60" stroke={INK} strokeWidth="2" fill="none" />
      <path d="M 12 60 L 74 0" stroke={YELLOW} strokeWidth="4" fill="none" />
      <circle
        cx="52"
        cy="40"
        r="5"
        fill={YELLOW}
        className="transition-transform duration-500 group-hover:translate-x-[18px] group-hover:translate-y-[-17px]"
      />
    </Plate>
  );
}

/**
 * Circuit — the closed loop. One track with no ends, a start line you have to
 * cross twice, and a car on each straight: the gap between them is the race.
 */
function RacingPlate() {
  return (
    <Plate>
      {/* One stroke that returns to where it started. The far corner is off the
          right edge, so the circuit is longer than the card. */}
      <path
        d="M 26 18 H 100 V 44 H 172 V 74 H 26 Z"
        fill="none"
        stroke={INK}
        strokeWidth="16"
        strokeLinejoin="miter"
      />

      {/* The line that turns a loop into a lap. */}
      <rect x="17" y="49" width="18" height="6" fill={YELLOW} />

      <rect x="64" y="13" width="16" height="10" fill={RED} />
      <rect x="88" y="69" width="16" height="10" fill={BLUE} />
    </Plate>
  );
}

/**
 * Standoff — you shoot where you face. Two fighters on their own ledges, two
 * shots already in the air, and neither of them is at the other's height.
 */
function PlatformerPlate() {
  return (
    <Plate>
      <rect x="0" y="28" width="54" height="7" fill={INK} />
      <rect x="92" y="52" width="68" height="7" fill={INK} />
      <rect x="0" y="78" width="160" height="12" fill={INK} />

      {/* Each shot leaves at the shooter's own chest height and misses. */}
      <rect x="36" y="19" width="124" height="3" fill={YELLOW} />
      <rect x="0" y="43" width="112" height="3" fill={YELLOW} />

      <rect x="26" y="14" width="10" height="14" fill={RED} />
      <rect x="112" y="38" width="10" height="14" fill={BLUE} />
    </Plate>
  );
}

/**
 * Tanks — the bank shot. The arena is a hard frame, so the line to your
 * opponent is never the straight one. Yellow marks where the shell turned.
 */
function TanksPlate() {
  return (
    <Plate>
      {/* Walls, thick enough to be the subject rather than the border. */}
      <rect x="0" y="0" width="160" height="9" fill={INK} />
      <rect x="0" y="81" width="160" height="9" fill={INK} />
      <rect x="0" y="0" width="9" height="90" fill={INK} />
      <rect x="151" y="0" width="9" height="90" fill={INK} />
      <rect x="100" y="58" width="26" height="23" fill={INK} />

      <polyline
        points="26,64 151,26 95,9 47,24"
        fill="none"
        stroke={YELLOW}
        strokeWidth="3"
        strokeLinejoin="miter"
      />
      <rect x="147" y="22" width="8" height="8" fill={YELLOW} />
      <rect x="91" y="5" width="8" height="8" fill={YELLOW} />

      <rect x="20" y="59" width="13" height="11" fill={RED} />
      <rect x="33" y="62" width="11" height="3" fill={INK} />
      <rect x="34" y="21" width="13" height="11" fill={BLUE} />
      <rect x="47" y="24" width="11" height="3" fill={INK} />
    </Plate>
  );
}

/**
 * Snake Duel — the cut-off. Red has spent its whole length drawing a wall
 * around blue. The pellet blue needed is on the outside of it.
 */
/* Grid geometry and the trail mark, at module scope so the two snakes below
   are built from one definition of a cell. */
const SN_CELL = 12;
const snX = (c: number) => c * SN_CELL - 6;
const snY = (r: number) => r * SN_CELL + 2;

/** A run of grid cells with the head marked, so the trail has a direction. */
function Trail({ cells, fill }: { cells: [number, number][]; fill: string }) {
  const [hc, hr] = cells[cells.length - 1];
  return (
    <g>
      {cells.map(([c, r]) => (
        <rect key={`${c}-${r}`} x={snX(c)} y={snY(r)} width="11" height="11" fill={fill} />
      ))}
      <rect x={snX(hc) + 3} y={snY(hr) + 3} width="5" height="5" fill={INK} />
    </g>
  );
}

function SnakePlate() {
  // Red enters off the left edge and spirals shut. Its head is the last cell.
  const red: [number, number][] = [
    [0, 1], [1, 1], [2, 1], [3, 1], [4, 1], [5, 1], [6, 1], [7, 1], [8, 1],
    [8, 2], [8, 3], [8, 4], [8, 5],
    [7, 5], [6, 5], [5, 5], [4, 5], [3, 5], [2, 5],
    [2, 4], [2, 3], [2, 2],
  ];
  // Blue, still moving, one cell from a wall that wasn't there two turns ago.
  const blue: [number, number][] = [[3, 3], [4, 3], [5, 3], [6, 3], [7, 3]];

  return (
    <Plate>
      <Trail cells={red} fill={RED} />
      <Trail cells={blue} fill={BLUE} />
      <circle cx={snX(11) + 5.5} cy={snY(6) + 5.5} r="5" fill={YELLOW} />
    </Plate>
  );
}

/**
 * Orbit — the bent path. The faint rule is where the shot was aimed; the black
 * one is where the star sent it. Nothing in this game travels straight.
 */
function SpacewarPlate() {
  return (
    <Plate>
      <circle cx="80" cy="45" r="32" fill="none" stroke="var(--faint)" strokeWidth="2" />

      {/* Aim, then outcome. */}
      <path d="M -6 66 H 166" stroke="var(--faint)" strokeWidth="2" fill="none" />
      <path
        d="M -6 66 C 36 66, 74 68, 96 56 C 112 47, 116 24, 112 -6"
        fill="none"
        stroke={INK}
        strokeWidth="3"
      />

      <circle cx="80" cy="45" r="13" fill={YELLOW} />

      <polygon points="4,58 18,66 4,74" fill={RED} />
      <polygon points="120,6 104,15 120,22" fill={BLUE} />
    </Plate>
  );
}

/**
 * Salvo — the chain. Warheads fall on a fan of fixed lines; one interceptor
 * climbs, detonates, and its blast sets off the next. Two shots ate three.
 */
function MissilesPlate() {
  const apex: [number, number] = [70, -30];
  const targets = [2, 40, 74, 116, 150];

  return (
    <Plate>
      {targets.map((x) => (
        <path
          key={x}
          d={`M ${apex[0]} ${apex[1]} L ${x} 84`}
          stroke={BLUE}
          strokeWidth="2"
          fill="none"
        />
      ))}

      {/* The two warheads still falling. */}
      <rect x="123" y="47" width="7" height="7" fill={BLUE} />
      <rect x="43" y="57" width="7" height="7" fill={BLUE} />

      {/* Cities, and one that black has already taken. */}
      <rect x="-4" y="76" width="24" height="14" fill={RED} />
      <rect x="28" y="76" width="24" height="14" fill={RED} />
      <rect x="60" y="84" width="24" height="6" fill={INK} />
      <rect x="92" y="76" width="24" height="14" fill={RED} />
      <rect x="124" y="76" width="24" height="14" fill={RED} />

      <rect x="86.5" y="36" width="3" height="48" fill={YELLOW} />
      <circle cx="88" cy="36" r="16" fill={YELLOW} />
      <circle cx="46" cy="18" r="10" fill={YELLOW} />
    </Plate>
  );
}

/**
 * Volley — the arc. The ball strobed along one parabola: up off the dome, over
 * the net, and down onto the floor, which is the only thing that ends a rally.
 */
function VolleyPlate() {
  // y = 0.01997 (x - 88)^2 + 12 — the same curve the ball actually flies.
  const trace = [36, 48, 60, 72, 84, 96, 108, 120, 132].map(
    (x) => [x, 0.01997 * (x - 88) ** 2 + 12] as const,
  );

  return (
    <Plate>
      <rect x="0" y="80" width="160" height="10" fill={INK} />
      <rect x="76" y="30" width="5" height="50" fill={INK} />

      {/* Half-discs: the one shape in this game that is genuinely round. */}
      <path d="M -6 80 A 22 22 0 0 1 38 80 Z" fill={RED} />
      <path d="M 90 80 A 18 18 0 0 1 126 80 Z" fill={BLUE} />

      {trace.map(([x, y]) => (
        <circle key={x} cx={x} cy={y} r="2.6" fill={YELLOW} />
      ))}
      <circle cx="144" cy="75" r="5" fill={YELLOW} />
    </Plate>
  );
}

/**
 * Fuse — the cross. A maze of blocks, hard ones you can't move and soft ones
 * you can, and a blast that only travels along the two axes it was lit on.
 */
function BomberPlate() {
  const cell = 16;
  const px = (c: number) => c * cell - 4;
  const py = (r: number) => r * cell - 3;
  const key = (c: number, r: number) => `${c},${r}`;

  // Cleared by the blast, plus the cell blue is standing in.
  const clear = new Set([
    key(4, 0), key(4, 1), key(4, 2), key(4, 3), key(4, 4),
    key(2, 2), key(3, 2), key(5, 2), key(6, 2),
    key(6, 4),
  ]);

  const blocks = [];
  for (let c = 0; c < 10; c++) {
    for (let r = 0; r < 6; r++) {
      if (clear.has(key(c, r))) continue;
      const hard = c % 2 === 1 && r % 2 === 1;
      if (!hard && (c + r * 3) % 3 === 0) continue;
      blocks.push(
        <rect
          key={key(c, r)}
          x={px(c)}
          y={py(r)}
          width="15"
          height="15"
          fill={hard ? INK : "var(--faint)"}
        />,
      );
    }
  }

  return (
    <Plate>
      {blocks}

      <g className="origin-center transition-transform duration-300 group-hover:scale-105">
        <rect x={px(2)} y={py(2)} width={cell * 4 + 15} height="15" fill={YELLOW} />
        <rect x={px(4)} y={py(0)} width="15" height={cell * 4 + 15} fill={YELLOW} />
      </g>

      {/* Red is in the arm. Blue is one block off it. */}
      <circle cx={px(4) + 7.5} cy={py(4) + 7.5} r="5.5" fill={RED} />
      <circle cx={px(6) + 7.5} cy={py(4) + 7.5} r="5.5" fill={BLUE} />
    </Plate>
  );
}

/**
 * Derby — the fifty-fifty. Two cars, one ball, and a goal mouth behind each of
 * them. Everything in the frame is aimed at the middle. Hover resolves it.
 */
function SoccerPlate() {
  return (
    <Plate>
      <circle cx="80" cy="45" r="26" fill="none" stroke="var(--faint)" strokeWidth="2" />
      <rect x="79" y="0" width="2" height="90" fill="var(--faint)" />

      {/* Goal mouths: posts out of each edge, the gap between them the target. */}
      <rect x="0" y="22" width="12" height="6" fill={INK} />
      <rect x="0" y="62" width="12" height="6" fill={INK} />
      <rect x="148" y="22" width="12" height="6" fill={INK} />
      <rect x="148" y="62" width="12" height="6" fill={INK} />

      <g transform="rotate(30 50 24)">
        <rect x="42" y="18.5" width="16" height="11" fill={RED} />
        <rect x="55" y="18.5" width="3" height="11" fill={INK} />
      </g>
      <g transform="rotate(30 112 66)">
        <rect x="104" y="60.5" width="16" height="11" fill={BLUE} />
        <rect x="104" y="60.5" width="3" height="11" fill={INK} />
      </g>

      <circle
        cx="80"
        cy="45"
        r="7"
        fill={YELLOW}
        className="transition-transform duration-500 group-hover:translate-x-[26px]"
      />
    </Plate>
  );
}

/**
 * Chess — the fork. One knight, one trunk, two branches: both are legal and
 * only one of them can be answered. Fill weight says which side a piece is on,
 * the way the board itself does — White hollow, Black solid.
 */
function ChessPlate() {
  const cell = 26;
  // Indices run one square outside the frame on every side, so the board is
  // cut by the card rather than fitted to it. Dark squares are the game's own.
  const dark = [];
  for (let i = 0; i < 7; i++) {
    for (let j = 0; j < 5; j++) {
      if ((i + j) % 2 !== 0) continue;
      dark.push(
        <rect
          key={`${i}-${j}`}
          x={(i - 1) * cell + 16}
          y={(j - 1) * cell + 6}
          width={cell}
          height={cell}
          fill="var(--faint)"
        />,
      );
    }
  }

  return (
    <Plate>
      {dark}

      {/* Two knight moves from one square: two across, then one either way.
          They share the long leg, so the mark is the shape of the problem. */}
      <g stroke={YELLOW} strokeWidth="5" strokeLinecap="square" fill="none">
        <path d="M 55 45 H 107" />
        <path d="M 107 19 V 71" />
      </g>

      {/* Black's knight, solid. White's king and the piece beside it, hollow —
          and there is no move that answers both. */}
      <circle cx="55" cy="45" r="11" fill={BLUE} />
      <rect x="97" y="9" width="20" height="20" fill={PAPER} stroke={RED} strokeWidth="3.5" />
      <circle cx="107" cy="71" r="10" fill={PAPER} stroke={RED} strokeWidth="3.5" />
    </Plate>
  );
}

function PokerPlate() {
  // Two hole cards, one hollow and one solid, fanned over a stack of chips in
  // three seats' colours. The yellow is the bet going in.
  return (
    <Plate>
      <g transform="rotate(-10 58 46)">
        <rect x="34" y="16" width="34" height="50" fill={PAPER} stroke={INK} strokeWidth="3.5" />
        <path d="M 51 32 L 59 42 L 51 52 L 43 42 Z" fill="none" stroke={INK} strokeWidth="3" />
      </g>
      <g transform="rotate(8 80 46)">
        <rect x="62" y="18" width="34" height="50" fill="var(--card)" stroke={INK} strokeWidth="3.5" />
        <path d="M 79 33 C 88 41 88 50 79 50 C 70 50 70 41 79 33 Z" fill={INK} />
        <rect x="77.5" y="48" width="3" height="7" fill={INK} />
      </g>
      <circle cx="124" cy="68" r="11" fill={RED} stroke={INK} strokeWidth="3" />
      <circle cx="124" cy="56" r="11" fill={BLUE} stroke={INK} strokeWidth="3" />
      <circle cx="124" cy="44" r="11" fill={YELLOW} stroke={INK} strokeWidth="3" />
      <rect x="0" y="82" width="160" height="8" fill={INK} />
    </Plate>
  );
}

function ChessOddsPlate() {
  // The chess plate's checker, with one hollow piece lifted off the board and
  // set aside — what the game is about. The yellow bar is the gap it leaves.
  const cell = 26;
  const dark = [];
  for (let i = 0; i < 7; i++) {
    for (let j = 0; j < 5; j++) {
      if ((i + j) % 2 !== 0) continue;
      dark.push(
        <rect key={`${i}-${j}`} x={(i - 1) * cell + 16} y={(j - 1) * cell + 6} width={cell} height={cell} fill="var(--faint)" />,
      );
    }
  }
  return (
    <Plate>
      {dark}
      <rect x="29" y="58" width="26" height="6" fill={YELLOW} />
      <circle cx="42" cy="45" r="10" fill={BLUE} />
      <rect x="112" y="14" width="22" height="22" fill={PAPER} stroke={RED} strokeWidth="3.5" />
      <path d="M 97 25 H 68" stroke={INK} strokeWidth="3.5" />
      <path d="M 68 25 L 76 19 M 68 25 L 76 31" stroke={INK} strokeWidth="3.5" fill="none" />
    </Plate>
  );
}

/** Fallback for a game registered without a plate of its own. */
function GenericPlate({ index }: { index: number }) {
  const color = [RED, BLUE, YELLOW][index % 3];
  return (
    <Plate>
      <rect x="20" y="14" width="46" height="46" fill={color} />
      <circle cx="112" cy="52" r="26" fill="none" stroke={INK} strokeWidth="4" />
      <rect x="20" y="72" width="120" height="5" fill={INK} />
    </Plate>
  );
}

const PLATES: Record<string, () => React.JSX.Element> = {
  connect4: Connect4Plate,
  dots: DotsPlate,
  battleship: BattleshipPlate,
  pong: PongPlate,
  racing: RacingPlate,
  platformer: PlatformerPlate,
  tanks: TanksPlate,
  snake: SnakePlate,
  spacewar: SpacewarPlate,
  missiles: MissilesPlate,
  volley: VolleyPlate,
  bomber: BomberPlate,
  soccer: SoccerPlate,
  chess: ChessPlate,
  "chess-odds": ChessOddsPlate,
  poker: PokerPlate,
};

export function GamePlate({ id, index }: { id: string; index: number }) {
  const Specific = PLATES[id];
  return Specific ? <Specific /> : <GenericPlate index={index} />;
}

/**
 * The hero. Two stations — a red square and a blue circle — held apart by the
 * width of the plate and joined by a single black rule. That is the entire
 * product in four shapes.
 */
export function HeroPlate() {
  return (
    <svg viewBox="0 0 220 220" aria-hidden className="block h-auto w-full">
      <rect x="0" y="0" width="220" height="220" fill="var(--card)" />

      {/*
        One diagonal organises the whole field, corner to corner, and the two
        stations sit on it: seat 0's square at the near end, seat 1's circle at
        the far end. That is the product — two players, one line between them.
      */}
      <path d="M 16 16 L 204 204" stroke={INK} strokeWidth="6" />

      {/* Filled quarter disc, top right. Weight opposite the circle, so the
          composition balances on the diagonal instead of sliding off it. */}
      <path d="M 134 16 A 70 70 0 0 1 204 86 L 204 16 Z" fill={YELLOW} />

      <rect x="16" y="16" width="70" height="70" fill={RED} />
      <circle cx="150" cy="150" r="48" fill={BLUE} />

      {/* Counterweight in the one empty corner. */}
      <rect x="16" y="188" width="16" height="16" fill={INK} />
    </svg>
  );
}
