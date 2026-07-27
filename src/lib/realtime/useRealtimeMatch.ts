"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { NetStatus, RealtimeGameDef, Seat } from "@/games/types";
import { createPeer, type PeerHandle } from "./peer";

/**
 * The netcode every realtime game shares. Games supply a pure `step`; this owns
 * the loop, the peer connection, and the host/guest split — so adding a fourth
 * realtime game means writing physics and a renderer, nothing else.
 *
 * Seat 0 hosts and owns the truth. Seat 1 runs the identical `step` locally so
 * it renders at a full 60fps between the host's snapshots, then reconciles when
 * one arrives. Both sides build their starting world from the same server-issued
 * seed, so nobody has to wait for a first snapshot to draw something.
 */

/** How often the host publishes the authoritative world. */
const SNAPSHOT_HZ = 20;
/** How often the guest publishes its input. */
const INPUT_HZ = 30;
/** Never advance more than this in one frame, or a tab-switch explodes the sim. */
const MAX_FRAME_SECONDS = 0.25;

type HostMessage = { t: "s"; w: unknown; i: unknown; n: number };
type GuestMessage = { t: "i"; i: unknown };

export type RealtimeMatchOptions = {
  seat: Seat;
  /** How many seats the match holds. */
  playerCount: number;
  opponentPresent: boolean;
  /** From the server record, so both peers build the same starting world. */
  seed: number;
  /** Bumped on rematch; a change rebuilds the world on both sides. */
  round: number;
  /** Server's view of whether the match is finished. */
  over: boolean;
  sendSignal: (data: unknown) => void;
  onSignal: (handler: (from: Seat, data: unknown) => void) => () => void;
  /** Host-only. Reports the outcome so the room records it. */
  reportResult: (winner: Seat | null) => void;
};

export function useRealtimeMatch<W, I>(
  game: RealtimeGameDef<W, I>,
  options: RealtimeMatchOptions
) {
  const { seat, playerCount, opponentPresent, seed, round, over, sendSignal, onSignal, reportResult } =
    options;
  const isHost = seat === 0;

  const worldRef = useRef<W>(game.createWorld(seed, playerCount));
  const localInputRef = useRef<I>(game.emptyInput());
  const remoteInputRef = useRef<I>(game.emptyInput());
  const peerRef = useRef<PeerHandle | null>(null);
  const reportedRef = useRef(false);
  const [net, setNet] = useState<NetStatus>({ mode: "connecting", rttMs: null });

  // Read through refs so the animation loop never restarts on a prop change.
  // Written in an effect rather than during render: a one-commit lag is
  // harmless here, and mutating refs mid-render is not safe under concurrent
  // rendering.
  const gameRef = useRef(game);
  const overRef = useRef(over);
  const reportRef = useRef(reportResult);
  useEffect(() => {
    gameRef.current = game;
    overRef.current = over;
    reportRef.current = reportResult;
  }, [game, over, reportResult]);

  const setInput = useCallback((input: I) => {
    localInputRef.current = input;
  }, []);

  /** Rebuild the world whenever the server hands us a new round or seed. */
  useEffect(() => {
    worldRef.current = gameRef.current.createWorld(seed, playerCount);
    localInputRef.current = gameRef.current.emptyInput();
    remoteInputRef.current = gameRef.current.emptyInput();
    reportedRef.current = false;
  }, [seed, round, playerCount]);

  // --- transport -----------------------------------------------------------
  useEffect(() => {
    // Nothing to connect to yet; `net` is derived below rather than set here,
    // so this doesn't need to touch state.
    if (!opponentPresent) return;

    const peer = createPeer({
      seat,
      opponentPresent,
      sendSignal,
      onStatus: setNet,
      onMessage: (message) => {
        const msg = message as HostMessage | GuestMessage | null;
        if (!msg || typeof msg !== "object") return;

        if (msg.t === "i" && isHost) {
          remoteInputRef.current = msg.i as I;
          return;
        }
        if (msg.t === "s" && !isHost) {
          const authoritative = msg.w as W;
          remoteInputRef.current = msg.i as I;
          const def = gameRef.current;
          worldRef.current = def.reconcile
            ? def.reconcile(worldRef.current, authoritative, seat)
            : authoritative;
        }
      },
    });

    peerRef.current = peer.handle;
    const detach = onSignal((from, data) => {
      if (from === seat) return;
      void peer.receiveSignal(data);
    });

    return () => {
      detach();
      peer.handle.close();
      peerRef.current = null;
    };
  }, [seat, isHost, opponentPresent, sendSignal, onSignal]);

  // --- the loop ------------------------------------------------------------
  useEffect(() => {
    let frame = 0;
    let last = performance.now();
    let accumulator = 0;
    let sinceSnapshot = 0;
    let sinceInput = 0;
    let sequence = 0;

    const tick = (now: number) => {
      frame = requestAnimationFrame(tick);
      const def = gameRef.current;

      const elapsed = Math.min((now - last) / 1000, MAX_FRAME_SECONDS);
      last = now;

      // A finished match freezes on its last frame until the room resets it.
      if (overRef.current || !opponentPresent) return;

      accumulator += elapsed;
      const inputs: [I, I] = isHost
        ? [localInputRef.current, remoteInputRef.current]
        : [remoteInputRef.current, localInputRef.current];

      let steps = 0;
      while (accumulator >= def.dt && steps < 8) {
        worldRef.current = def.step(worldRef.current, inputs, def.dt);
        accumulator -= def.dt;
        steps++;
      }
      // Badly behind (backgrounded tab, slow device): drop the debt rather
      // than spiral trying to catch up.
      if (accumulator > def.dt * 8) accumulator = 0;

      const peer = peerRef.current;

      if (isHost) {
        // Only the host decides the match is over, and only says so once.
        const outcome = def.result(worldRef.current);
        if (outcome.over && !reportedRef.current) {
          reportedRef.current = true;
          reportRef.current(outcome.winner);
        }

        sinceSnapshot += elapsed;
        if (peer && sinceSnapshot >= 1 / SNAPSHOT_HZ) {
          sinceSnapshot = 0;
          peer.send({
            t: "s",
            w: worldRef.current,
            i: localInputRef.current,
            n: ++sequence,
          } satisfies HostMessage);
        }
      } else {
        sinceInput += elapsed;
        if (peer && sinceInput >= 1 / INPUT_HZ) {
          sinceInput = 0;
          peer.send({ t: "i", i: localInputRef.current } satisfies GuestMessage);
        }
      }
    };

    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [isHost, opponentPresent]);

  return useMemo(
    () => ({
      worldRef: worldRef as { readonly current: W },
      setInput,
      // With no opponent there is no peer to report on, so show "connecting"
      // regardless of whatever the last teardown left behind.
      net: opponentPresent ? net : ({ mode: "connecting", rttMs: null } as NetStatus),
      isHost,
    }),
    [setInput, net, opponentPresent, isHost]
  );
}
