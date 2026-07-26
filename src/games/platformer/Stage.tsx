"use client";

import { useEffect, useRef } from "react";
import { Eyebrow, Panel, StatusLine } from "@/components/ui";
import type { PlayerIndex, StageProps } from "@/games/types";
import {
  BULLET_R,
  FIELD_H,
  FIELD_W,
  MAX_HEALTH,
  MAX_LIVES,
  PLAYER_H,
  PLAYER_W,
  SOLIDS,
  SPAWNS,
  type Fighter,
  type PlatformerInput,
  type PlatformerWorld,
} from "./engine";

const PAPER = "#f0ebdf";
const CARD = "#ffffff";
const INK = "#141310";
const MUTED = "#6d6759";
const FAINT = "#d5cebc";
const P0 = "#d5311f";
const P1 = "#1b4a9c";
const ACCENT = "#f0b510";

const SEAT_COLOR = [P0, P1] as const;
const SEAT_NAME = ["RED", "BLUE"] as const;

const FONT = 'ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif';

type Held = { left: boolean; right: boolean; jump: boolean; shoot: boolean };
type View = { scale: number; ox: number; oy: number };

export default function PlatformerStage({
  worldRef,
  seat,
  setInput,
  net,
  players,
  presence,
  result,
}: StageProps<PlatformerWorld, PlatformerInput>) {
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  const heldRef = useRef<Held>({ left: false, right: false, jump: false, shoot: false });
  const aimRef = useRef({ x: seat === 0 ? FIELD_W - 260 : 260, y: 470 });
  const viewRef = useRef<View>({ scale: 1, ox: 0, oy: 0 });
  const resizeRef = useRef(true);

  // Chrome the draw loop needs but that changes at React's pace, not 60fps.
  const hudRef = useRef({ net, players, presence, result });
  useEffect(() => {
    hudRef.current = { net, players, presence, result };
  });

  /* ------------------------------- input ------------------------------- */

  useEffect(() => {
    const held = heldRef.current;

    const onKey = (e: KeyboardEvent, down: boolean) => {
      switch (e.code) {
        case "ArrowLeft":
        case "KeyA":
          if (e.code === "ArrowLeft") e.preventDefault();
          held.left = down;
          break;
        case "ArrowRight":
        case "KeyD":
          if (e.code === "ArrowRight") e.preventDefault();
          held.right = down;
          break;
        case "ArrowUp":
        case "Space":
        case "KeyW":
          if (e.code !== "KeyW") e.preventDefault();
          held.jump = down;
          break;
        case "ArrowDown":
          e.preventDefault();
          break;
        default:
          break;
      }
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.repeat) {
        if (e.code === "Space" || e.code.startsWith("Arrow")) e.preventDefault();
        return;
      }
      onKey(e, true);
    };
    const onKeyUp = (e: KeyboardEvent) => onKey(e, false);

    const toField = (clientX: number, clientY: number) => {
      const canvas = canvasRef.current;
      if (!canvas) return;
      const rect = canvas.getBoundingClientRect();
      const { scale, ox, oy } = viewRef.current;
      if (scale <= 0) return;
      // Undo the letterbox offset *and* the fit scale — offsetX alone is wrong.
      const x = (clientX - rect.left - ox) / scale;
      const y = (clientY - rect.top - oy) / scale;
      aimRef.current = {
        x: Math.max(0, Math.min(FIELD_W, x)),
        y: Math.max(0, Math.min(FIELD_H, y)),
      };
    };

    const onMove = (e: MouseEvent) => toField(e.clientX, e.clientY);
    const onDown = (e: MouseEvent) => {
      if (e.button !== 0) return;
      toField(e.clientX, e.clientY);
      held.shoot = true;
    };
    const onUp = (e: MouseEvent) => {
      if (e.button === 0) held.shoot = false;
    };
    const onTouch = (e: TouchEvent) => {
      const t = e.touches[0];
      if (t) toField(t.clientX, t.clientY);
    };
    const onBlur = () => {
      held.left = false;
      held.right = false;
      held.jump = false;
      held.shoot = false;
    };
    const onContextMenu = (e: MouseEvent) => e.preventDefault();

    const canvas = canvasRef.current;
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    window.addEventListener("blur", onBlur);
    canvas?.addEventListener("mousedown", onDown);
    canvas?.addEventListener("contextmenu", onContextMenu);
    canvas?.addEventListener("touchmove", onTouch, { passive: true });
    canvas?.addEventListener("touchstart", onTouch, { passive: true });

    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
      window.removeEventListener("blur", onBlur);
      canvas?.removeEventListener("mousedown", onDown);
      canvas?.removeEventListener("contextmenu", onContextMenu);
      canvas?.removeEventListener("touchmove", onTouch);
      canvas?.removeEventListener("touchstart", onTouch);
    };
  }, []);

  /* ------------------------------ draw loop ----------------------------- */

  useEffect(() => {
    const canvas = canvasRef.current;
    const wrap = wrapRef.current;
    if (!canvas || !wrap) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    let frame = 0;
    let dpr = 1;
    let cssW = 1;
    let cssH = 1;

    const observer = new ResizeObserver(() => {
      resizeRef.current = true;
    });
    observer.observe(wrap);

    const applySize = () => {
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      cssW = Math.max(1, wrap.clientWidth);
      cssH = Math.max(1, wrap.clientHeight);
      canvas.width = Math.round(cssW * dpr);
      canvas.height = Math.round(cssH * dpr);
      canvas.style.width = `${cssW}px`;
      canvas.style.height = `${cssH}px`;
      const scale = Math.min(cssW / FIELD_W, cssH / FIELD_H);
      viewRef.current = {
        scale,
        ox: (cssW - FIELD_W * scale) / 2,
        oy: (cssH - FIELD_H * scale) / 2,
      };
    };

    const text = (
      s: string,
      x: number,
      y: number,
      color: string,
      size: number,
      align: CanvasTextAlign = "left",
      weight = "600",
    ) => {
      ctx.fillStyle = color;
      ctx.font = `${weight} ${size}px ${FONT}`;
      ctx.textAlign = align;
      ctx.textBaseline = "alphabetic";
      ctx.fillText(s, x, y);
    };

    const panel = (x: number, y: number, w: number, h: number) => {
      ctx.fillStyle = CARD;
      ctx.fillRect(x, y, w, h);
      ctx.strokeStyle = INK;
      ctx.lineWidth = 3;
      ctx.strokeRect(x + 1.5, y + 1.5, w - 3, h - 3);
    };

    const drawFighter = (f: Fighter, idx: PlayerIndex, tick: number) => {
      const color = SEAT_COLOR[idx];
      const cx = f.x + PLAYER_W / 2;
      const cy = f.y + PLAYER_H / 2 - 2;

      let dx = f.aimX - cx;
      let dy = f.aimY - cy;
      const len = Math.sqrt(dx * dx + dy * dy);
      if (len < 0.001) {
        dx = f.facing;
        dy = 0;
      } else {
        dx /= len;
        dy /= len;
      }

      // Barrel first, so the body sits on top of its root.
      ctx.strokeStyle = INK;
      ctx.lineWidth = 5;
      ctx.lineCap = "butt";
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.lineTo(cx + dx * 24, cy + dy * 24);
      ctx.stroke();

      const blinking = f.invuln > 0 && tick % 10 < 5;
      if (f.flash > 0) {
        ctx.fillStyle = INK;
        ctx.fillRect(f.x, f.y, PLAYER_W, PLAYER_H);
      } else if (blinking) {
        ctx.strokeStyle = color;
        ctx.lineWidth = 3;
        ctx.strokeRect(f.x + 1.5, f.y + 1.5, PLAYER_W - 3, PLAYER_H - 3);
      } else {
        ctx.fillStyle = color;
        ctx.fillRect(f.x, f.y, PLAYER_W, PLAYER_H);
        ctx.fillStyle = INK;
        ctx.fillRect(f.facing === 1 ? f.x + PLAYER_W - 9 : f.x + 3, f.y + 6, 6, 6);
      }

      // Health pip over the head.
      const pipW = 26;
      const px = cx - pipW / 2;
      const py = f.y - 12;
      ctx.fillStyle = PAPER;
      ctx.fillRect(px, py, pipW, 5);
      ctx.fillStyle = color;
      ctx.fillRect(px, py, (pipW * Math.max(0, f.health)) / MAX_HEALTH, 5);
      ctx.strokeStyle = INK;
      ctx.lineWidth = 1;
      ctx.strokeRect(px - 0.5, py - 0.5, pipW + 1, 6);

      if (idx === seat) {
        ctx.strokeStyle = INK;
        ctx.lineWidth = 2;
        ctx.strokeRect(f.x - 3, f.y - 3, PLAYER_W + 6, PLAYER_H + 6);
        ctx.fillStyle = ACCENT;
        ctx.beginPath();
        ctx.moveTo(cx - 7, py - 8);
        ctx.lineTo(cx + 7, py - 8);
        ctx.lineTo(cx, py - 1);
        ctx.closePath();
        ctx.fill();
      }
    };

    const drawDown = (f: Fighter, idx: PlayerIndex) => {
      const spawn = SPAWNS[idx];
      const cx = spawn.x + PLAYER_W / 2;
      ctx.strokeStyle = SEAT_COLOR[idx];
      ctx.lineWidth = 2;
      ctx.setLineDash([6, 5]);
      ctx.strokeRect(spawn.x + 1, spawn.y + 1, PLAYER_W - 2, PLAYER_H - 2);
      ctx.setLineDash([]);
      if (f.lives > 0) {
        text(`${Math.ceil(f.respawn / 60)}`, cx, spawn.y - 10, INK, 18, "center", "700");
      }
    };

    const drawHud = (world: PlatformerWorld) => {
      const barW = 196;
      const barH = 13;
      for (let i = 0; i < 2; i++) {
        const idx: PlayerIndex = i === 0 ? 0 : 1;
        const f = world.fighters[idx];
        const right = idx === 1;
        const x0 = right ? 932 - barW : 28;
        const color = SEAT_COLOR[idx];
        const meta = hudRef.current.players[idx];
        const who = meta ? meta.name.slice(0, 12) : "open seat";
        const label = `${SEAT_NAME[idx]} · ${who}${idx === seat ? " (you)" : ""}`;

        text(label.toUpperCase(), right ? 932 : 28, 24, INK, 11, right ? "right" : "left");

        ctx.fillStyle = CARD;
        ctx.fillRect(x0, 32, barW, barH);
        const frac = Math.max(0, Math.min(1, f.health / MAX_HEALTH));
        ctx.fillStyle = color;
        if (right) ctx.fillRect(x0 + barW * (1 - frac), 32, barW * frac, barH);
        else ctx.fillRect(x0, 32, barW * frac, barH);
        ctx.strokeStyle = INK;
        ctx.lineWidth = 2;
        ctx.strokeRect(x0 - 1, 31, barW + 2, barH + 2);

        for (let l = 0; l < MAX_LIVES; l++) {
          const lx = right ? 932 - 11 - l * 15 : 28 + l * 15;
          if (l < f.lives) {
            ctx.fillStyle = color;
            ctx.fillRect(lx, 53, 11, 11);
          } else {
            ctx.strokeStyle = FAINT;
            ctx.lineWidth = 2;
            ctx.strokeRect(lx + 1, 54, 9, 9);
          }
        }
      }

      const { net: n } = hudRef.current;
      const rtt = n.rttMs === null ? "" : ` · ${Math.round(n.rttMs)} ms`;
      text(`${n.mode}${rtt}`, FIELD_W / 2, 24, MUTED, 11, "center", "500");
    };

    const draw = () => {
      frame = requestAnimationFrame(draw);
      if (resizeRef.current) {
        resizeRef.current = false;
        applySize();
      }
      const world = worldRef.current;
      if (!world) return;
      const { scale, ox, oy } = viewRef.current;

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.fillStyle = CARD;
      ctx.fillRect(0, 0, cssW, cssH);

      ctx.save();
      ctx.translate(ox, oy);
      ctx.scale(scale, scale);
      ctx.beginPath();
      ctx.rect(0, 0, FIELD_W, FIELD_H);
      ctx.clip();

      ctx.fillStyle = PAPER;
      ctx.fillRect(0, 0, FIELD_W, FIELD_H);

      // Background rhythm — a plain hatch, no gradients.
      ctx.strokeStyle = FAINT;
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (let x = 72; x < FIELD_W; x += 72) {
        ctx.moveTo(x + 0.5, 0);
        ctx.lineTo(x + 0.5, FIELD_H);
      }
      ctx.stroke();

      // Spawn marks.
      ctx.strokeStyle = FAINT;
      ctx.lineWidth = 2;
      for (const s of SPAWNS) {
        ctx.strokeRect(s.x + PLAYER_W / 2 - 9, s.y + PLAYER_H - 4, 18, 4);
      }

      ctx.fillStyle = INK;
      for (const s of SOLIDS) ctx.fillRect(s.x, s.y, s.w, s.h);

      ctx.fillStyle = INK;
      for (const s of world.sparks) ctx.fillRect(s.x - 1.5, s.y - 1.5, 3, 3);

      for (const b of world.bullets) {
        ctx.save();
        ctx.translate(b.x, b.y);
        ctx.rotate(Math.atan2(b.vy, b.vx));
        ctx.fillStyle = SEAT_COLOR[b.owner];
        ctx.fillRect(-9, -BULLET_R + 1, 12, BULLET_R * 2 - 2);
        ctx.restore();
      }

      for (let i = 0; i < 2; i++) {
        const idx: PlayerIndex = i === 0 ? 0 : 1;
        const f = world.fighters[idx];
        if (f.respawn > 0) drawDown(f, idx);
        else drawFighter(f, idx, world.tick);
      }

      // Crosshair — my aim only, always ACCENT.
      const aim = aimRef.current;
      ctx.strokeStyle = ACCENT;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(aim.x - 13, aim.y);
      ctx.lineTo(aim.x - 5, aim.y);
      ctx.moveTo(aim.x + 5, aim.y);
      ctx.lineTo(aim.x + 13, aim.y);
      ctx.moveTo(aim.x, aim.y - 13);
      ctx.lineTo(aim.x, aim.y - 5);
      ctx.moveTo(aim.x, aim.y + 5);
      ctx.lineTo(aim.x, aim.y + 13);
      ctx.stroke();
      ctx.fillStyle = ACCENT;
      ctx.fillRect(aim.x - 1.5, aim.y - 1.5, 3, 3);

      drawHud(world);

      const hud = hudRef.current;
      if (hud.result.over) {
        const winner: PlayerIndex | null = hud.result.winner;
        const w = 420;
        const h = 132;
        const x = (FIELD_W - w) / 2;
        const y = 200;
        panel(x, y, w, h);
        const title =
          winner === null ? "DOUBLE KNOCKOUT" : winner === seat ? "YOU WIN" : `${SEAT_NAME[winner]} WINS`;
        text(title, FIELD_W / 2, y + 58, winner === null ? INK : SEAT_COLOR[winner], 30, "center", "700");
        text(
          winner === null ? "Both fighters out of lives." : "Three lives down — match over.",
          FIELD_W / 2,
          y + 92,
          MUTED,
          13,
          "center",
          "500",
        );
      } else if (!hud.presence[seat === 0 ? 1 : 0]) {
        const w = 380;
        const h = 70;
        const x = (FIELD_W - w) / 2;
        const y = 230;
        panel(x, y, w, h);
        text("WAITING FOR OPPONENT", FIELD_W / 2, y + 34, INK, 16, "center", "700");
        text("Share the room link to start.", FIELD_W / 2, y + 55, MUTED, 12, "center", "500");
      }

      ctx.restore();

      // Field border, drawn in screen space so it stays crisp.
      ctx.strokeStyle = INK;
      ctx.lineWidth = 2;
      ctx.strokeRect(ox + 1, oy + 1, FIELD_W * scale - 2, FIELD_H * scale - 2);

      const held = heldRef.current;
      setInput({
        left: held.left,
        right: held.right,
        jump: held.jump,
        shoot: held.shoot,
        aimX: aim.x,
        aimY: aim.y,
      });
    };

    frame = requestAnimationFrame(draw);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
    };
  }, [worldRef, seat, setInput]);

  /* -------------------------------- chrome ------------------------------- */

  const opponentHere = presence[seat === 0 ? 1 : 0];
  const status = result.over
    ? result.winner === null
      ? "Double knockout — nobody walks away."
      : result.winner === seat
        ? "You take the arena."
        : "You're out of lives."
    : opponentHere
      ? "Three lives each. Take the last one."
      : "Waiting for your opponent…";
  const tone = result.over ? "good" : opponentHere ? "active" : "idle";

  return (
    <div className="flex w-full flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
        <Eyebrow>Standoff</Eyebrow>
        <span className="text-xs text-[var(--muted)]">
          A/D or ←/→ move · W, ↑ or space jump · mouse aims · click fires
        </span>
      </div>

      <Panel inset className="p-2">
        <div ref={wrapRef} className="relative aspect-[12/7] max-h-[70vh] w-full">
          <canvas ref={canvasRef} className="block h-full w-full select-none touch-none" />
        </div>
      </Panel>

      <StatusLine tone={tone}>{status}</StatusLine>
    </div>
  );
}
