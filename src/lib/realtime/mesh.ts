"use client";

import type { NetStatus, Seat } from "@/games/types";
import { createPeer, type PeerHandle } from "./peer";

/**
 * The transport for a realtime match of any size.
 *
 * Two players need one connection and the shape barely matters. Three and four
 * do, so this fixes it: **a star centred on the host**. Seat 0 holds a link to
 * every other seat; the guests hold one link each, to the host, and never talk
 * to each other. That falls straight out of the simulation model — the host
 * already owns the authoritative world and the guests already only predict it,
 * so a guest has nothing to say that anyone but the host needs to hear.
 *
 * A full mesh would cost `n(n-1)/2` connections to carry the same information,
 * and would then need a story for what happens when two guests disagree. The
 * star has one authority by construction, which is the same trade the two-player
 * version already made.
 *
 * Addressing rides inside the signalling payload rather than in the server's
 * envelope. `publishSignal` fans out to everyone in the room, so with four
 * players an offer meant for seat 2 also lands on seats 1 and 3; each link
 * therefore stamps `to`, and anything addressed elsewhere is dropped on arrival.
 * The server stays exactly as dumb as it was — it relays opaque bytes and knows
 * nothing about who is hosting.
 */

/** Seat 0 hosts. The same constant the server-side record uses. */
const HOST_SEAT: Seat = 0;

type Envelope = { to: Seat; p: unknown };

export type MeshHandle = {
  /** Send to every connected remote. */
  broadcast: (message: unknown) => void;
  /** Send to one remote. Guests only ever address the host. */
  sendTo: (seat: Seat, message: unknown) => void;
  close: () => void;
};

export type MeshOptions = {
  seat: Seat;
  playerCount: number;
  sendSignal: (data: unknown) => void;
  /** Receives a decoded game message and the seat it came from. */
  onMessage: (from: Seat, message: unknown) => void;
  onStatus: (status: NetStatus) => void;
};

export function createMesh(options: MeshOptions) {
  const { seat, playerCount, sendSignal, onMessage, onStatus } = options;
  const isHost = seat === HOST_SEAT;

  // A host links to every guest; a guest links only to the host.
  const remotes: Seat[] = isHost
    ? Array.from({ length: playerCount }, (_, i) => i).filter((s) => s !== HOST_SEAT)
    : [HOST_SEAT];

  const links = new Map<Seat, { handle: PeerHandle; receiveSignal: (data: unknown) => void }>();
  const statuses = new Map<Seat, NetStatus>();
  let disposed = false;

  /*
    One readout for what is really several connections. The mode is the worst
    link, because a match is only as good as its slowest player: if any guest is
    still negotiating the host is "connecting", and if any has fallen back to the
    server relay the whole match is running at relay latency for that player.
    The rtt shown is the largest, for the same reason.
  */
  function publishStatus() {
    if (disposed) return;
    const all = [...statuses.values()];
    if (all.length === 0) {
      onStatus({ mode: "connecting", rttMs: null });
      return;
    }
    const mode: NetStatus["mode"] = all.some((s) => s.mode === "connecting")
      ? "connecting"
      : all.some((s) => s.mode === "failed")
        ? "failed"
        : all.some((s) => s.mode === "relay")
          ? "relay"
          : "p2p";
    const rtts = all.map((s) => s.rttMs).filter((v): v is number => v !== null);
    onStatus({ mode, rttMs: rtts.length ? Math.max(...rtts) : null });
  }

  for (const remote of remotes) {
    const peer = createPeer({
      seat,
      opponentPresent: true,
      // Stamp every outgoing signal with its destination, so the room's fan-out
      // doesn't feed one link's offer into another link's state machine.
      sendSignal: (data: unknown) => sendSignal({ to: remote, p: data } satisfies Envelope),
      onStatus: (status) => {
        statuses.set(remote, status);
        publishStatus();
      },
      onMessage: (message) => onMessage(remote, message),
    });
    links.set(remote, peer);
    statuses.set(remote, { mode: "connecting", rttMs: null });
  }
  publishStatus();

  return {
    handle: {
      broadcast(message: unknown) {
        for (const link of links.values()) link.handle.send(message);
      },
      sendTo(target: Seat, message: unknown) {
        links.get(target)?.handle.send(message);
      },
      close() {
        disposed = true;
        for (const link of links.values()) link.handle.close();
        links.clear();
      },
    } satisfies MeshHandle,

    /** Route one relayed signal to the link it belongs to, if any. */
    receiveSignal(from: Seat, data: unknown) {
      if (disposed || from === seat) return;
      const envelope = data as Envelope | null;
      if (!envelope || typeof envelope !== "object" || !("to" in envelope)) return;
      // Addressed to someone else in a room of three or four.
      if (envelope.to !== seat) return;
      links.get(from)?.receiveSignal(envelope.p);
    },
  };
}
