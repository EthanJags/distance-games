"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";

/**
 * Touch controls for the realtime games.
 *
 * Every stage already reads the keyboard, and ten stages growing their own
 * touch handling would be ten chances to disagree about what a tap means. So
 * this doesn't add an input path at all — it **synthesises key events**. A
 * thumb on the d-pad dispatches the same `keydown`/`keyup` on `window` that a
 * finger on an arrow key would, and the game never learns the difference.
 *
 * Both `key` and `code` are set, because the two paths in the stages read
 * different fields: online handlers switch on `key`, hot-seat handlers on
 * `code`. Filling in one and not the other would work in exactly half the
 * cases, which is the worst possible outcome to debug.
 *
 * Two layouts. Online, one player holds the device and gets a d-pad and action
 * keys wired to the local seat's arrows. Hot-seat gets one pad per seat, wired
 * to that seat's own cluster — two people really do share a phone held sideways,
 * and without this the "same screen" mode is keyboard-only and therefore
 * unplayable on the device most likely to be lying on the table.
 */

type Binding = { key: string; code: string };

const UP: Binding = { key: "ArrowUp", code: "ArrowUp" };
const DOWN: Binding = { key: "ArrowDown", code: "ArrowDown" };
const LEFT: Binding = { key: "ArrowLeft", code: "ArrowLeft" };
const RIGHT: Binding = { key: "ArrowRight", code: "ArrowRight" };
/* The action keys every stage already accepts for the local seat. */
const FIRE: Binding = { key: " ", code: "Space" };
const ALT_A: Binding = { key: "q", code: "KeyQ" };
const ALT_B: Binding = { key: "e", code: "KeyE" };

/**
 * The hot-seat clusters, matching what the stages bind by `code`. Seats 2 and 3
 * exist for completeness but are not offered on touch — four thumbs on one
 * phone is not a thing, and a four-pad layout would leave no room for the game.
 */
const SEAT_SCHEMES: { up: Binding; down: Binding; left: Binding; right: Binding; act: Binding }[] = [
  {
    up: { key: "w", code: "KeyW" },
    down: { key: "s", code: "KeyS" },
    left: { key: "a", code: "KeyA" },
    right: { key: "d", code: "KeyD" },
    act: FIRE,
  },
  {
    up: UP,
    down: DOWN,
    left: LEFT,
    right: RIGHT,
    act: { key: "Shift", code: "ShiftRight" },
  },
];

function press(binding: Binding, down: boolean) {
  window.dispatchEvent(
    new KeyboardEvent(down ? "keydown" : "keyup", {
      key: binding.key,
      code: binding.code,
      bubbles: true,
    })
  );
}

/** A key-shaped button. Held while the finger is down, released on any exit. */
function Pad({
  binding,
  label,
  className = "",
  wide = false,
}: {
  binding: Binding;
  label: string;
  className?: string;
  wide?: boolean;
}) {
  const held = useRef(false);
  const [lit, setLit] = useState(false);

  // A finger that slides off the button, or a tab that loses focus mid-press,
  // must not leave the key stuck down — that reads as a game that has frozen.
  useEffect(() => {
    const release = () => {
      if (!held.current) return;
      held.current = false;
      setLit(false);
      press(binding, false);
    };
    window.addEventListener("pointerup", release);
    window.addEventListener("pointercancel", release);
    window.addEventListener("blur", release);
    return () => {
      window.removeEventListener("pointerup", release);
      window.removeEventListener("pointercancel", release);
      window.removeEventListener("blur", release);
      release();
    };
  }, [binding]);

  return (
    <button
      aria-label={label}
      onPointerDown={(e) => {
        e.preventDefault();
        if (held.current) return;
        held.current = true;
        setLit(true);
        press(binding, true);
      }}
      className={`flex items-center justify-center border-2 border-[var(--ink)] font-medium
                  select-none ${wide ? "h-14 px-6" : "size-14"} ${
                    lit ? "bg-[var(--ink)] text-[var(--paper)]" : "bg-[var(--card)] text-[var(--ink)]"
                  } ${className}`}
      style={{ touchAction: "none" }}
    >
      {label}
    </button>
  );
}

/*
  Feature detection, not a user-agent sniff: a laptop with a touchscreen still
  has a keyboard and shouldn't lose half its screen to a d-pad. Read through
  `useSyncExternalStore` so the server renders the same thing the client's first
  paint does — the media query doesn't exist during SSR.
*/
function coarseQuery(): MediaQueryList | null {
  return typeof window === "undefined" ? null : window.matchMedia("(pointer: coarse)");
}

function subscribeCoarse(onChange: () => void): () => void {
  const query = coarseQuery();
  query?.addEventListener("change", onChange);
  return () => query?.removeEventListener("change", onChange);
}

/** A cross of four directions plus one action, sized for a thumb. */
function SeatPad({ seat }: { seat: number }) {
  const scheme = SEAT_SCHEMES[seat];
  if (!scheme) return null;
  return (
    <div className="flex flex-col items-center gap-1.5">
      <div className="grid grid-cols-3 grid-rows-3 gap-1">
        <span />
        <Pad binding={scheme.up} label="↑" />
        <span />
        <Pad binding={scheme.left} label="←" />
        <span />
        <Pad binding={scheme.right} label="→" />
        <span />
        <Pad binding={scheme.down} label="↓" />
        <span />
      </div>
      <Pad
        binding={scheme.act}
        label="ACT"
        wide
        className="!bg-[var(--accent)]"
      />
    </div>
  );
}

export function TouchControls({ hotseatSeats }: { hotseatSeats?: number }) {
  const coarse = useSyncExternalStore(
    subscribeCoarse,
    () => coarseQuery()?.matches ?? false,
    () => false
  );

  if (!coarse) return null;

  /*
    Hot-seat: a pad per player, pushed to opposite edges so two people can hold
    the same phone without their thumbs meeting in the middle. Only the first
    two seats get pads — past that, hand it to a keyboard.
  */
  if (hotseatSeats) {
    const seats = Math.min(hotseatSeats, SEAT_SCHEMES.length);
    return (
      <div className="mt-4 flex items-end justify-between gap-3 select-none">
        {Array.from({ length: seats }, (_, seat) => (
          <div key={seat} className="flex flex-col items-center gap-1.5">
            <span
              className="eyebrow"
              style={{ color: seat === 0 ? "var(--p0)" : "var(--p1)" }}
            >
              P{seat + 1}
            </span>
            <SeatPad seat={seat} />
          </div>
        ))}
      </div>
    );
  }

  return (
    <div className="mt-4 flex items-end justify-between gap-4 select-none">
      {/* Movement, laid out as the cross it stands for. */}
      <div className="grid grid-cols-3 grid-rows-3 gap-1.5">
        <span />
        <Pad binding={UP} label="↑" />
        <span />
        <Pad binding={LEFT} label="←" />
        <span />
        <Pad binding={RIGHT} label="→" />
        <span />
        <Pad binding={DOWN} label="↓" />
        <span />
      </div>

      {/* Actions. Yellow is the affordance colour, so the primary one wears it. */}
      <div className="flex flex-col items-end gap-1.5">
        <div className="flex gap-1.5">
          <Pad binding={ALT_A} label="Q" />
          <Pad binding={ALT_B} label="E" />
        </div>
        <Pad binding={FIRE} label="ACTION" wide className="!bg-[var(--accent)]" />
      </div>
    </div>
  );
}
