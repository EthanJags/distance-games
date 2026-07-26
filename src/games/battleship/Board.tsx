"use client";

import { useMemo, useState } from "react";
import type { CSSProperties, ReactNode } from "react";
import { Button, Eyebrow, Panel, StatusLine } from "@/components/ui";
import type { BoardProps } from "@/games/types";
import { otherSeat, seatColor } from "@/games/types";
import type { BattleshipView, Placement } from "./engine";
import { BS_FLEET, BS_SIZE, buildFleet, cellsFor, randomFleet } from "./engine";

/*
  Battleship — a nautical chart in two phases.

  Phase 1 (placing) is entirely local: nothing reaches the server until the
  player locks in. Note that `currentPlayer` is null during setup, so `isMyTurn`
  is false for BOTH players here — placement must never be gated on it.

  Phase 2 (firing) draws two charts. Everything drawn on the enemy chart comes
  from `view.outgoing` and `view.enemySunk`; the projection deliberately hides
  everything else and this component never tries to infer it.
*/

const LETTERS = "ABCDEFGHIJ";
const FLEET_COUNT = BS_FLEET.length;

function rowOf(idx: number) {
  return Math.floor(idx / BS_SIZE);
}
function colOf(idx: number) {
  return idx % BS_SIZE;
}
function coord(idx: number) {
  return `${LETTERS[rowOf(idx)]}${colOf(idx) + 1}`;
}

/** Outline only the outer edge of a hull, so a ship reads as one shape. */
function hullShadow(cells: Set<number>, idx: number, color: string) {
  const r = rowOf(idx);
  const c = colOf(idx);
  const parts: string[] = [];
  if (r === 0 || !cells.has(idx - BS_SIZE)) parts.push(`inset 0 1px 0 0 ${color}`);
  if (r === BS_SIZE - 1 || !cells.has(idx + BS_SIZE)) parts.push(`inset 0 -1px 0 0 ${color}`);
  if (c === 0 || !cells.has(idx - 1)) parts.push(`inset 1px 0 0 0 ${color}`);
  if (c === BS_SIZE - 1 || !cells.has(idx + 1)) parts.push(`inset -1px 0 0 0 ${color}`);
  return parts.join(", ");
}

const HULL_ALIVE_TINT = "rgba(230, 237, 248, 0.06)";
const HULL_SUNK_TINT = "rgba(255, 107, 107, 0.14)";
const HIT_TINT = "rgba(255, 107, 107, 0.1)";

function MissMark() {
  return (
    <span
      aria-hidden
      className="animate-pop block rounded-full border border-[var(--haze)] opacity-60"
      style={{ width: "22%", height: "22%" }}
    />
  );
}

function HitMark() {
  return (
    <svg aria-hidden viewBox="0 0 10 10" className="animate-pop" style={{ width: "62%", height: "62%" }}>
      <line x1="1.8" y1="1.8" x2="8.2" y2="8.2" stroke="var(--bad)" strokeWidth="1.7" strokeLinecap="round" />
      <line x1="8.2" y1="1.8" x2="1.8" y2="8.2" stroke="var(--bad)" strokeWidth="1.7" strokeLinecap="round" />
    </svg>
  );
}

/** The 10x10 chart with A–J / 1–10 gutters. Cell contents are supplied by the caller. */
function ChartGrid({
  renderCell,
  onLeave,
  onRotate,
}: {
  renderCell: (idx: number) => ReactNode;
  onLeave?: () => void;
  onRotate?: () => void;
}) {
  const nodes: ReactNode[] = [<div key="corner" />];
  for (let c = 0; c < BS_SIZE; c++) {
    nodes.push(
      <div
        key={`col-${c}`}
        className="tabular flex items-end justify-center pb-[3px] text-[9px] leading-none text-[var(--haze)] sm:text-[10px]"
      >
        {c + 1}
      </div>,
    );
  }
  for (let r = 0; r < BS_SIZE; r++) {
    nodes.push(
      <div
        key={`row-${r}`}
        className="tabular flex items-center justify-center pr-[3px] text-[9px] leading-none text-[var(--haze)] sm:text-[10px]"
      >
        {LETTERS[r]}
      </div>,
    );
    for (let c = 0; c < BS_SIZE; c++) {
      const idx = r * BS_SIZE + c;
      nodes.push(
        <div
          key={idx}
          className={`relative aspect-square border-t border-l border-[var(--line)] bg-[var(--ink-sunken)] ${
            c === BS_SIZE - 1 ? "border-r" : ""
          } ${r === BS_SIZE - 1 ? "border-b" : ""}`}
        >
          {renderCell(idx)}
        </div>,
      );
    }
  }

  return (
    <div
      className="mx-auto grid w-full max-w-[520px] select-none"
      style={{ gridTemplateColumns: `minmax(0,0.6fr) repeat(${BS_SIZE}, minmax(0,1fr))` }}
      onMouseLeave={onLeave}
      onContextMenu={
        onRotate
          ? (e) => {
              e.preventDefault();
              onRotate();
            }
          : undefined
      }
    >
      {nodes}
    </div>
  );
}

function Pips({ size, color, filled }: { size: number; color: string; filled: boolean }) {
  return (
    <span aria-hidden className="flex items-center gap-[2px]">
      {Array.from({ length: size }, (_, i) => (
        <span
          key={i}
          className="block size-[6px]"
          style={{
            backgroundColor: filled ? color : "transparent",
            boxShadow: `inset 0 0 0 1px ${filled ? color : "var(--line-bright)"}`,
          }}
        />
      ))}
    </span>
  );
}

export default function BattleshipBoard({
  view,
  seat,
  isMyTurn,
  result,
  sendMove,
  error,
}: BoardProps<BattleshipView>) {
  const opp = otherSeat(seat);
  const myColor = seatColor(seat);
  const oppColor = seatColor(opp);

  const [placements, setPlacements] = useState<(Placement | null)[]>(() => BS_FLEET.map(() => null));
  const [activeShip, setActiveShip] = useState<number | null>(0);
  const [dir, setDir] = useState<"h" | "v">("h");
  const [hover, setHover] = useState<number | null>(null);

  const locked = view.submitted[seat];

  // cell -> { ship index, all cells of that ship }. Server truth once locked in.
  const myHull = useMemo(() => {
    const map = new Map<number, { ship: number; cells: Set<number> }>();
    if (locked && view.myFleet) {
      view.myFleet.forEach((s, i) => {
        const cells = new Set(s.cells);
        for (const cell of s.cells) map.set(cell, { ship: i, cells });
      });
    } else {
      placements.forEach((p, i) => {
        if (!p) return;
        const list = cellsFor(p, BS_FLEET[i].size);
        const cells = new Set(list);
        for (const cell of list) map.set(cell, { ship: i, cells });
      });
    }
    return map;
  }, [locked, view.myFleet, placements]);

  const preview = useMemo(() => {
    if (locked || activeShip === null || hover === null) return null;
    const size = BS_FLEET[activeShip].size;
    const r = rowOf(hover);
    const c = colOf(hover);
    // Clip to the board so a ship hanging off the edge still shows a red ghost.
    const shown: number[] = [];
    for (let i = 0; i < size; i++) {
      const rr = dir === "v" ? r + i : r;
      const cc = dir === "h" ? c + i : c;
      if (rr < BS_SIZE && cc < BS_SIZE) shown.push(rr * BS_SIZE + cc);
    }
    const legal = shown.length === size && shown.every((cell) => !myHull.has(cell));
    return { cells: new Set(shown), legal };
  }, [locked, activeShip, hover, dir, myHull]);

  const placedCount = placements.filter((p) => p !== null).length;
  const filled = placements.filter((p): p is Placement => p !== null);
  const built = filled.length === FLEET_COUNT ? buildFleet(filled) : null;
  const fleetReady = built !== null && built.ok;
  const localError = built !== null && !built.ok ? built.error : null;

  function rotate() {
    setDir((d) => (d === "h" ? "v" : "h"));
  }

  function nextUnplaced(list: (Placement | null)[], from: number) {
    for (let i = 1; i <= FLEET_COUNT; i++) {
      const j = (from + i) % FLEET_COUNT;
      if (list[j] === null) return j;
    }
    return null;
  }

  function liftShip(i: number) {
    const p = placements[i];
    if (p) setDir(p.dir);
    setPlacements((prev) => prev.map((x, j) => (j === i ? null : x)));
    setActiveShip(i);
  }

  function handlePlace(idx: number) {
    if (locked) return;
    if (activeShip !== null) {
      const cells = cellsFor({ r: rowOf(idx), c: colOf(idx), dir }, BS_FLEET[activeShip].size);
      if (cells.length > 0 && cells.every((cell) => !myHull.has(cell))) {
        const next = placements.slice();
        next[activeShip] = { r: rowOf(idx), c: colOf(idx), dir };
        setPlacements(next);
        setActiveShip(nextUnplaced(next, activeShip));
        return;
      }
    }
    // Clicking a ship already on the chart picks it back up.
    const occupant = myHull.get(idx);
    if (occupant) liftShip(occupant.ship);
  }

  function lockIn() {
    if (!fleetReady) return;
    sendMove({ type: "place", placements: filled });
  }

  // ---- firing-phase derived data -------------------------------------------

  const outgoing = useMemo(
    () => new Map<number, boolean>(view.outgoing.map((s) => [s.idx, s.hit])),
    [view.outgoing],
  );
  const incoming = useMemo(
    () => new Map<number, boolean>(view.incoming.map((s) => [s.idx, s.hit])),
    [view.incoming],
  );

  const enemyHull = useMemo(() => {
    const map = new Map<number, Set<number>>();
    for (const ship of view.enemySunk) {
      const cells = new Set(ship.cells);
      for (const cell of ship.cells) map.set(cell, cells);
    }
    return map;
  }, [view.enemySunk]);

  const enemySunkNames = useMemo(() => new Set(view.enemySunk.map((s) => s.name)), [view.enemySunk]);

  /** Which of MY ships are gone — my own fleet plus the shots I've taken. */
  const mySunkShips = useMemo(() => {
    const fleet = view.myFleet;
    if (!fleet) return [];
    const hits = new Set(view.incoming.filter((s) => s.hit).map((s) => s.idx));
    return fleet.map((s) => s.cells.every((c) => hits.has(c)));
  }, [view.myFleet, view.incoming]);

  /** Name + length only — the roster never needs positions. */
  const myRoster: { name: string; size: number }[] =
    view.myFleet ?? BS_FLEET.map((s) => ({ name: s.name, size: s.size }));

  const canFire = view.phase === "firing" && isMyTurn && !result.over;
  const hoverTint = seat === 0 ? "enabled:hover:bg-[var(--p0-soft)]" : "enabled:hover:bg-[var(--p1-soft)]";
  const turnRing =
    canFire ? (seat === 0 ? "ring-1 ring-[var(--p0)]" : "ring-1 ring-[var(--p1)]") : "";

  const lastShot = view.lastShot;
  const readout = (() => {
    if (!lastShot) return null;
    const at = coord(lastShot.idx);
    if (lastShot.by === seat) {
      if (lastShot.sunk) return { text: `You sank the ${lastShot.sunk} at ${at}`, tone: "good" as const };
      if (lastShot.hit) return { text: `Direct hit at ${at}`, tone: "good" as const };
      return { text: `You missed at ${at}`, tone: "idle" as const };
    }
    const struck = view.myFleet?.find((s) => s.cells.includes(lastShot.idx))?.name;
    if (lastShot.sunk) return { text: `They sank your ${lastShot.sunk} at ${at}`, tone: "error" as const };
    if (lastShot.hit)
      return { text: struck ? `They hit your ${struck} at ${at}` : `They hit you at ${at}`, tone: "error" as const };
    return { text: `They missed at ${at}`, tone: "good" as const };
  })();

  // ---- cell renderers ------------------------------------------------------

  function renderPlacingCell(idx: number) {
    const occupant = myHull.get(idx);
    const ghost = preview?.cells.has(idx) ?? false;
    const ghostColor = preview?.legal ? "var(--good)" : "var(--bad)";

    const style: CSSProperties = {};
    if (ghost) {
      style.backgroundColor = preview?.legal ? "rgba(110, 231, 168, 0.16)" : HIT_TINT;
      style.boxShadow = `inset 0 0 0 1px ${ghostColor}`;
    } else if (occupant) {
      style.backgroundColor = HULL_ALIVE_TINT;
      style.boxShadow = hullShadow(occupant.cells, idx, myColor);
    }

    const shipName = occupant ? BS_FLEET[occupant.ship].name : null;
    const label = shipName ? `${coord(idx)}, ${shipName}` : `${coord(idx)}, empty water`;

    return (
      <button
        type="button"
        disabled={locked}
        onClick={() => handlePlace(idx)}
        onMouseEnter={() => setHover(idx)}
        onFocus={() => setHover(idx)}
        aria-label={
          locked
            ? label
            : activeShip !== null
              ? `Place ${BS_FLEET[activeShip].name} at ${coord(idx)}`
              : label
        }
        className="absolute inset-0 flex items-center justify-center transition-colors disabled:cursor-default"
        style={style}
      />
    );
  }

  function renderEnemyCell(idx: number) {
    const shot = outgoing.get(idx);
    const fired = shot !== undefined;
    const sunkCells = enemyHull.get(idx);

    const style: CSSProperties = {};
    if (sunkCells) {
      style.backgroundColor = HULL_SUNK_TINT;
      style.boxShadow = hullShadow(sunkCells, idx, "var(--bad)");
    } else if (shot) {
      style.backgroundColor = HIT_TINT;
    }

    const state = sunkCells ? "sunk" : shot ? "hit" : fired ? "miss" : null;
    const label = state ? `${coord(idx)}, ${state}` : `Fire at ${coord(idx)}`;

    return (
      <button
        type="button"
        disabled={!canFire || fired}
        onClick={() => sendMove({ type: "fire", idx })}
        aria-label={label}
        title={coord(idx)}
        className={`absolute inset-0 flex items-center justify-center transition-colors disabled:cursor-default ${hoverTint}`}
        style={style}
      >
        {fired ? (shot ? <HitMark /> : <MissMark />) : null}
        {lastShot && lastShot.by === seat && lastShot.idx === idx ? (
          <span
            aria-hidden
            className="animate-flash pointer-events-none absolute inset-0"
            style={{ boxShadow: `inset 0 0 0 2px ${myColor}` }}
          />
        ) : null}
      </button>
    );
  }

  function renderMyCell(idx: number) {
    const occupant = myHull.get(idx);
    const shot = incoming.get(idx);
    const fired = shot !== undefined;
    const sunk = occupant ? mySunkShips[occupant.ship] === true : false;
    const hullColor = sunk ? "var(--bad)" : myColor;

    const style: CSSProperties = {};
    if (occupant) {
      style.backgroundColor = sunk ? HULL_SUNK_TINT : HULL_ALIVE_TINT;
      style.boxShadow = hullShadow(occupant.cells, idx, hullColor);
    }

    return (
      <div className="absolute inset-0 flex items-center justify-center" style={style}>
        {fired ? (shot ? <HitMark /> : <MissMark />) : null}
        {lastShot && lastShot.by !== seat && lastShot.idx === idx ? (
          <span
            aria-hidden
            className="animate-flash pointer-events-none absolute inset-0"
            style={{ boxShadow: `inset 0 0 0 2px ${oppColor}` }}
          />
        ) : null}
      </div>
    );
  }

  // ---- phase 1: placing ----------------------------------------------------

  if (view.phase === "placing") {
    return (
      <div
        className="flex flex-col gap-3"
        onKeyDown={(e) => {
          if (!locked && (e.key === "r" || e.key === "R")) {
            e.preventDefault();
            rotate();
          }
        }}
      >
        <StatusLine tone={locked ? "idle" : "active"}>
          {locked
            ? "Fleet locked. Waiting for your opponent to place theirs."
            : `Position your fleet — ${placedCount} of ${FLEET_COUNT} ships placed`}
        </StatusLine>

        <div className="grid gap-3 md:grid-cols-[minmax(0,1fr)_minmax(200px,240px)]">
          <Panel inset className="p-2 sm:p-3">
            <div className="mb-2 flex items-baseline justify-between gap-2">
              <Eyebrow>Your waters</Eyebrow>
              <span className="tabular text-[11px] text-[var(--haze)]">
                {placedCount}/{FLEET_COUNT}
              </span>
            </div>
            <ChartGrid
              renderCell={renderPlacingCell}
              onLeave={() => setHover(null)}
              onRotate={locked ? undefined : rotate}
            />
          </Panel>

          <div className="flex flex-col gap-3">
            <Panel className="p-3">
              <Eyebrow>Fleet</Eyebrow>
              <ul className="mt-2 flex flex-col gap-1">
                {BS_FLEET.map((spec, i) => {
                  const isPlaced = locked ? true : placements[i] !== null;
                  const isActive = !locked && activeShip === i;
                  return (
                    <li key={spec.name}>
                      <button
                        type="button"
                        disabled={locked}
                        onClick={() => liftShip(i)}
                        aria-label={`${spec.name}, ${spec.size} cells, ${isPlaced ? "placed" : "not placed"}`}
                        aria-pressed={isActive}
                        className="flex w-full items-center justify-between gap-2 rounded-[var(--radius)] border px-2 py-1.5 text-left text-sm transition-colors disabled:cursor-default"
                        style={{
                          borderColor: isActive ? myColor : "var(--line)",
                          backgroundColor: isActive ? (seat === 0 ? "var(--p0-soft)" : "var(--p1-soft)") : "transparent",
                          color: isPlaced || isActive ? "var(--paper)" : "var(--haze)",
                        }}
                      >
                        <span className="truncate">{spec.name}</span>
                        <Pips size={spec.size} color={myColor} filled={isPlaced} />
                      </button>
                    </li>
                  );
                })}
              </ul>
            </Panel>

            {locked ? (
              <Panel className="p-3">
                <Eyebrow>Standing by</Eyebrow>
                <p className="mt-1.5 text-sm text-[var(--haze)]">
                  Fleet locked. Waiting for your opponent to place theirs.
                </p>
              </Panel>
            ) : (
              <Panel className="p-3">
                <Eyebrow>Controls</Eyebrow>
                <p className="tabular mt-1.5 text-[11px] text-[var(--haze)]">
                  Orientation: {dir === "h" ? "across" : "down"} · press R or right-click to rotate
                </p>
                <div className="mt-2 flex flex-wrap gap-2">
                  <Button variant="ghost" onClick={rotate} title="Rotate the active ship (R)">
                    Rotate
                  </Button>
                  <Button
                    variant="ghost"
                    onClick={() => {
                      setPlacements(randomFleet());
                      setActiveShip(null);
                      setHover(null);
                    }}
                  >
                    Randomize
                  </Button>
                  <Button
                    variant="ghost"
                    onClick={() => {
                      setPlacements(BS_FLEET.map(() => null));
                      setActiveShip(0);
                    }}
                  >
                    Clear
                  </Button>
                </div>
                <div className="mt-3">
                  <Button
                    variant="seat"
                    seat={seat}
                    disabled={!fleetReady}
                    onClick={lockIn}
                    className="w-full"
                  >
                    Lock in fleet
                  </Button>
                </div>
              </Panel>
            )}
          </div>
        </div>

        {error || localError ? <StatusLine tone="error">{error ?? localError}</StatusLine> : null}
      </div>
    );
  }

  // ---- phase 2: firing / over ---------------------------------------------

  const turnText = result.over
    ? view.winner === seat
      ? "Enemy fleet destroyed."
      : "Your fleet has been destroyed."
    : isMyTurn
      ? "Your shot — choose a target."
      : "Holding fire — waiting for their shot.";

  return (
    <div className="flex flex-col gap-3">
      <StatusLine tone={result.over ? (view.winner === seat ? "good" : "error") : isMyTurn ? "active" : "idle"}>
        {turnText}
      </StatusLine>

      <div className="grid gap-3 lg:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]">
        <Panel inset className={`p-2 sm:p-3 ${turnRing}`}>
          <div className="mb-2 flex items-baseline justify-between gap-2">
            <span className="eyebrow" style={{ color: oppColor }}>
              Enemy waters
            </span>
            <span className="tabular text-[11px] text-[var(--haze)]">
              {view.enemyShipsRemaining} afloat
            </span>
          </div>
          <ChartGrid renderCell={renderEnemyCell} />
          <p
            className="mt-2 text-center text-[11px]"
            role="status"
            aria-live="polite"
            style={{
              color:
                readout?.tone === "good"
                  ? "var(--good)"
                  : readout?.tone === "error"
                    ? "var(--bad)"
                    : "var(--haze)",
            }}
          >
            {readout ? readout.text : "No shots fired yet."}
          </p>
        </Panel>

        <Panel className="p-2 sm:p-3">
          <div className="mb-2 flex items-baseline justify-between gap-2">
            <span className="eyebrow" style={{ color: myColor }}>
              Your fleet
            </span>
            <span className="tabular text-[11px] text-[var(--haze)]">
              {view.myShipsRemaining} afloat
            </span>
          </div>
          <ChartGrid renderCell={renderMyCell} />
          <p className="sr-only">
            You have {view.myShipsRemaining} of {FLEET_COUNT} ships afloat and have taken{" "}
            {view.incoming.filter((s) => s.hit).length} hits.
          </p>
        </Panel>
      </div>

      <Panel className="p-3">
        <div className="grid grid-cols-2 gap-4 text-sm">
          <div>
            <div className="eyebrow" style={{ color: oppColor }}>
              Enemy · {view.enemyShipsRemaining}/{FLEET_COUNT}
            </div>
            <ul className="mt-1.5 flex flex-col gap-0.5">
              {BS_FLEET.map((spec) => {
                const down = enemySunkNames.has(spec.name);
                return (
                  <li
                    key={spec.name}
                    className="flex items-center justify-between gap-2"
                    style={{ color: down ? "var(--bad)" : "var(--haze)" }}
                  >
                    <span className={down ? "truncate line-through" : "truncate"}>{spec.name}</span>
                    <Pips size={spec.size} color={down ? "var(--bad)" : oppColor} filled={down} />
                  </li>
                );
              })}
            </ul>
          </div>
          <div>
            <div className="eyebrow" style={{ color: myColor }}>
              Yours · {view.myShipsRemaining}/{FLEET_COUNT}
            </div>
            <ul className="mt-1.5 flex flex-col gap-0.5">
              {myRoster.map((ship, i) => {
                const down = mySunkShips[i] === true;
                return (
                  <li
                    key={ship.name}
                    className="flex items-center justify-between gap-2"
                    style={{ color: down ? "var(--bad)" : "var(--paper)" }}
                  >
                    <span className={down ? "truncate line-through" : "truncate"}>{ship.name}</span>
                    <Pips size={ship.size} color={down ? "var(--bad)" : myColor} filled={!down} />
                  </li>
                );
              })}
            </ul>
          </div>
        </div>
      </Panel>

      {error ? <StatusLine tone="error">{error}</StatusLine> : null}
    </div>
  );
}
