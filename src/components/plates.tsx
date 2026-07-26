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
