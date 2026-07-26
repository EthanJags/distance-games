"use client";

import type { NetStatus, Seat } from "@/games/types";

/**
 * The realtime transport between two players.
 *
 * Preferred path is a WebRTC data channel: once it's up, per-tick traffic goes
 * browser-to-browser and never touches our server or Redis. That's what makes
 * 60fps games affordable and low-latency.
 *
 * Peer connections don't always establish — symmetric NATs on both ends will
 * defeat STUN, and we don't run a TURN relay. So there's a fallback that pushes
 * the same messages through the WebSocket signalling channel. It works, it's
 * slower, and it's rate-limited because every message is a Redis publish.
 */

/** Public STUN only. No TURN, so a small share of network pairs will fall back. */
const ICE_SERVERS: RTCIceServer[] = [
  { urls: ["stun:stun.l.google.com:19302", "stun:stun1.l.google.com:19302"] },
];

/** How long to wait for a data channel before giving up and relaying. */
const P2P_TIMEOUT_MS = 8000;
/** Fallback send rate. Each of these is a Redis publish, so keep it modest. */
export const RELAY_MIN_INTERVAL_MS = 50; // 20Hz

type SignalPayload =
  | { k: "offer"; sdp: string }
  | { k: "answer"; sdp: string }
  | { k: "ice"; candidate: RTCIceCandidateInit }
  /** Game traffic travelling the slow path. */
  | { k: "relay"; m: unknown }
  | { k: "ping"; t: number }
  | { k: "pong"; t: number };

export type PeerHandle = {
  /** Send a game message. Unreliable by design — drops are fine, staleness isn't. */
  send: (message: unknown) => void;
  close: () => void;
};

export type PeerOptions = {
  seat: Seat;
  /** True when the opponent is connected; connecting before that is pointless. */
  opponentPresent: boolean;
  sendSignal: (data: unknown) => void;
  onMessage: (message: unknown) => void;
  onStatus: (status: NetStatus) => void;
};

/**
 * Drives one peer connection. Seat 0 is the offerer, purely so the two sides
 * can't both offer at once — it has nothing to do with who hosts the game.
 */
export function createPeer(options: PeerOptions) {
  const { seat, sendSignal, onMessage, onStatus } = options;
  const isOfferer = seat === 0;

  let pc: RTCPeerConnection | null = null;
  let channel: RTCDataChannel | null = null;
  let mode: NetStatus["mode"] = "connecting";
  let rttMs: number | null = null;
  let disposed = false;
  let timeout: ReturnType<typeof setTimeout> | null = null;
  let pingTimer: ReturnType<typeof setInterval> | null = null;
  let lastRelayAt = 0;
  /** ICE can arrive before the remote description is set; hold it until then. */
  const pendingIce: RTCIceCandidateInit[] = [];
  let remoteDescriptionSet = false;

  function status(next: NetStatus["mode"]) {
    if (disposed || mode === next) return;
    mode = next;
    onStatus({ mode, rttMs });
  }

  function emitRtt(value: number) {
    rttMs = value;
    if (!disposed) onStatus({ mode, rttMs });
  }

  function startPings() {
    if (pingTimer) clearInterval(pingTimer);
    pingTimer = setInterval(() => {
      transmit({ k: "ping", t: Date.now() });
    }, 2000);
  }

  /** Raw transmit of a signalling-level payload down whichever path is up. */
  function transmit(payload: SignalPayload) {
    if (channel && channel.readyState === "open") {
      try {
        channel.send(JSON.stringify(payload));
        return;
      } catch {
        // Fall through to the relay.
      }
    }
    sendSignal(payload);
  }

  function handlePayload(payload: SignalPayload) {
    switch (payload.k) {
      case "ping":
        transmit({ k: "pong", t: payload.t });
        return;
      case "pong":
        emitRtt(Date.now() - payload.t);
        return;
      case "relay":
        onMessage(payload.m);
        return;
      default:
        return;
    }
  }

  function attachChannel(dc: RTCDataChannel) {
    channel = dc;
    dc.binaryType = "arraybuffer";

    dc.onopen = () => {
      if (timeout) clearTimeout(timeout);
      status("p2p");
      startPings();
    };
    dc.onclose = () => {
      // Losing the channel isn't fatal; the relay still carries everything.
      if (!disposed && mode === "p2p") status("relay");
    };
    dc.onmessage = (event) => {
      try {
        handlePayload(JSON.parse(String(event.data)) as SignalPayload);
      } catch {
        // Ignore junk.
      }
    };
  }

  async function connect() {
    if (typeof RTCPeerConnection === "undefined") {
      status("relay");
      startPings();
      return;
    }

    pc = new RTCPeerConnection({ iceServers: ICE_SERVERS });

    pc.onicecandidate = (event) => {
      if (event.candidate) sendSignal({ k: "ice", candidate: event.candidate.toJSON() });
    };

    pc.onconnectionstatechange = () => {
      if (!pc || disposed) return;
      if (pc.connectionState === "failed") status(channel?.readyState === "open" ? "p2p" : "relay");
    };

    if (isOfferer) {
      // Unordered + no retransmits: a stale frame is worse than a missing one.
      attachChannel(pc.createDataChannel("game", { ordered: false, maxRetransmits: 0 }));
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      sendSignal({ k: "offer", sdp: offer.sdp ?? "" });
    } else {
      pc.ondatachannel = (event) => attachChannel(event.channel);
    }

    // If the channel never opens, keep playing over the relay.
    timeout = setTimeout(() => {
      if (!disposed && mode === "connecting") {
        status("relay");
        startPings();
      }
    }, P2P_TIMEOUT_MS);
  }

  /** Feed a signal that arrived from the other seat via the WebSocket. */
  async function receiveSignal(data: unknown) {
    const payload = data as SignalPayload | null;
    if (!payload || typeof payload !== "object" || !("k" in payload)) return;

    // Game traffic and liveness checks can arrive on the slow path too.
    if (payload.k === "relay" || payload.k === "ping" || payload.k === "pong") {
      handlePayload(payload);
      return;
    }
    if (!pc) return;

    try {
      if (payload.k === "offer" && !isOfferer) {
        await pc.setRemoteDescription({ type: "offer", sdp: payload.sdp });
        remoteDescriptionSet = true;
        for (const candidate of pendingIce.splice(0)) {
          await pc.addIceCandidate(candidate).catch(() => undefined);
        }
        const answer = await pc.createAnswer();
        await pc.setLocalDescription(answer);
        sendSignal({ k: "answer", sdp: answer.sdp ?? "" });
      } else if (payload.k === "answer" && isOfferer) {
        await pc.setRemoteDescription({ type: "answer", sdp: payload.sdp });
        remoteDescriptionSet = true;
        for (const candidate of pendingIce.splice(0)) {
          await pc.addIceCandidate(candidate).catch(() => undefined);
        }
      } else if (payload.k === "ice") {
        if (remoteDescriptionSet) await pc.addIceCandidate(payload.candidate).catch(() => undefined);
        else pendingIce.push(payload.candidate);
      }
    } catch (err) {
      console.warn("[peer] signalling failed, falling back to relay", err);
      status("relay");
    }
  }

  const handle: PeerHandle = {
    send(message: unknown) {
      if (channel && channel.readyState === "open") {
        try {
          channel.send(JSON.stringify({ k: "relay", m: message }));
          return;
        } catch {
          // Fall through.
        }
      }
      // Slow path: throttled, because every send is a Redis publish.
      const now = Date.now();
      if (now - lastRelayAt < RELAY_MIN_INTERVAL_MS) return;
      lastRelayAt = now;
      sendSignal({ k: "relay", m: message });
    },
    close() {
      disposed = true;
      if (timeout) clearTimeout(timeout);
      if (pingTimer) clearInterval(pingTimer);
      try {
        channel?.close();
        pc?.close();
      } catch {
        // Already gone.
      }
      channel = null;
      pc = null;
    },
  };

  void connect();

  return { handle, receiveSignal };
}
