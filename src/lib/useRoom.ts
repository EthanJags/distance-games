"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { Seat } from "@/games/types";
import { HEARTBEAT_MS, type RoomSnapshot, type ServerMessage } from "@/server/protocol";

export type ConnectionState = "connecting" | "open" | "reconnecting" | "closed";

const PLAYER_ID_KEY = "dg:playerId";
const NAME_KEY = "dg:name";
const MAX_BACKOFF_MS = 15000;

/** Stable per-browser identity. This is what lets a refresh reclaim your seat. */
export function getPlayerId(): string {
  if (typeof window === "undefined") return "";
  let id = window.localStorage.getItem(PLAYER_ID_KEY);
  if (!id) {
    id = crypto.randomUUID();
    window.localStorage.setItem(PLAYER_ID_KEY, id);
  }
  return id;
}

/**
 * The stored display name is external state, so it's read through
 * `useSyncExternalStore` rather than an effect — that keeps SSR and the first
 * client render in agreement instead of flashing a mismatched value.
 */
const nameListeners = new Set<() => void>();

export function subscribeName(onChange: () => void): () => void {
  nameListeners.add(onChange);
  // Covers the same name being edited in another tab.
  window.addEventListener("storage", onChange);
  return () => {
    nameListeners.delete(onChange);
    window.removeEventListener("storage", onChange);
  };
}

export function getStoredName(): string {
  if (typeof window === "undefined") return "";
  return window.localStorage.getItem(NAME_KEY) ?? "";
}

/** The server has no localStorage, so it always renders the empty name. */
export function getServerName(): string {
  return "";
}

export function storeName(name: string) {
  if (typeof window === "undefined") return;
  window.localStorage.setItem(NAME_KEY, name);
  for (const listener of nameListeners) listener();
}

function resolveWsUrl(): string {
  const explicit = process.env.NEXT_PUBLIC_WS_URL;
  if (explicit) return explicit;
  const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
  return `${protocol}//${window.location.host}/api/ws`;
}

export type UseRoom = {
  snapshot: RoomSnapshot | null;
  connection: ConnectionState;
  /** Last rejected move, cleared on the next successful update. */
  error: string | null;
  /** Unrecoverable problem (room full, room gone). Reconnection has stopped. */
  fatal: string | null;
  sendMove: (move: unknown) => void;
  requestRematch: () => void;
  /** Start a game with everyone here. Between games only. */
  pickGame: (gameId: string) => void;
  /** Back to choosing a game. Mid-game this abandons it. */
  chooseAnother: () => void;
  /** Relay an opaque payload to the other seat. Used for WebRTC signalling. */
  sendSignal: (data: unknown) => void;
  /** Subscribe to signals from the other seat. Returns an unsubscribe. */
  onSignal: (handler: (from: Seat, data: unknown) => void) => () => void;
};

/**
 * Owns the socket for one room: connects, re-joins on every reconnect, and
 * heartbeats to keep presence fresh. Vercel cuts the connection when the
 * function hits its duration ceiling, so reconnecting is normal operation, not
 * an error path — state lives server-side, so nothing is lost.
 */
export function useRoom(code: string, name: string): UseRoom {
  const [snapshot, setSnapshot] = useState<RoomSnapshot | null>(null);
  const [connection, setConnection] = useState<ConnectionState>("connecting");
  const [error, setError] = useState<string | null>(null);
  const [fatal, setFatal] = useState<string | null>(null);

  const socketRef = useRef<WebSocket | null>(null);
  /**
   * Signal subscribers live in a ref so a reconnect doesn't drop them, and so
   * arriving signals never trigger a React render — they're 20-30/sec in the
   * relay fallback.
   */
  const signalHandlers = useRef(new Set<(from: Seat, data: unknown) => void>());
  const heartbeatRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const retryRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const backoffRef = useRef(500);
  const stoppedRef = useRef(false);
  // Held in a ref so renaming doesn't tear down a live socket.
  const nameRef = useRef(name);
  useEffect(() => {
    nameRef.current = name;
  }, [name]);

  const send = useCallback((payload: unknown) => {
    const socket = socketRef.current;
    if (socket && socket.readyState === WebSocket.OPEN) {
      socket.send(JSON.stringify(payload));
      return true;
    }
    return false;
  }, []);

  useEffect(() => {
    if (!code) return;
    stoppedRef.current = false;
    const playerId = getPlayerId();

    function cleanupTimers() {
      if (heartbeatRef.current) clearInterval(heartbeatRef.current);
      heartbeatRef.current = null;
      if (retryRef.current) clearTimeout(retryRef.current);
      retryRef.current = null;
    }

    function scheduleReconnect() {
      if (stoppedRef.current) return;
      setConnection("reconnecting");
      const delay = backoffRef.current;
      backoffRef.current = Math.min(delay * 2, MAX_BACKOFF_MS);
      retryRef.current = setTimeout(connect, delay);
    }

    function connect() {
      if (stoppedRef.current) return;

      let socket: WebSocket;
      try {
        socket = new WebSocket(resolveWsUrl());
      } catch {
        scheduleReconnect();
        return;
      }
      socketRef.current = socket;

      socket.onopen = () => {
        if (stoppedRef.current) return;
        backoffRef.current = 500;
        setConnection("open");
        socket.send(JSON.stringify({ t: "join", code, playerId, name: nameRef.current }));

        if (heartbeatRef.current) clearInterval(heartbeatRef.current);
        heartbeatRef.current = setInterval(() => {
          if (socket.readyState === WebSocket.OPEN) {
            socket.send(JSON.stringify({ t: "ping" }));
          }
        }, HEARTBEAT_MS);
      };

      socket.onmessage = (event) => {
        let message: ServerMessage;
        try {
          message = JSON.parse(String(event.data)) as ServerMessage;
        } catch {
          return;
        }

        if (message.t === "snapshot") {
          setSnapshot(message.room);
          setError(null);
          return;
        }
        if (message.t === "signal") {
          // Deliberately not React state: these are high-frequency and the
          // realtime layer consumes them imperatively.
          for (const handler of signalHandlers.current) {
            try {
              handler(message.from, message.data);
            } catch (err) {
              console.error("[room] signal handler threw", err);
            }
          }
          return;
        }
        if (message.t === "error") {
          if (message.fatal) {
            stoppedRef.current = true;
            cleanupTimers();
            setFatal(message.message);
            setConnection("closed");
          } else {
            setError(message.message);
          }
        }
      };

      socket.onclose = () => {
        if (heartbeatRef.current) clearInterval(heartbeatRef.current);
        heartbeatRef.current = null;
        if (stoppedRef.current) {
          setConnection("closed");
          return;
        }
        scheduleReconnect();
      };

      socket.onerror = () => {
        // `onclose` always follows, which is where reconnection is scheduled.
        socket.close();
      };
    }

    connect();

    return () => {
      stoppedRef.current = true;
      cleanupTimers();
      const socket = socketRef.current;
      socketRef.current = null;
      if (socket) {
        socket.onclose = null;
        socket.onerror = null;
        socket.close();
      }
    };
  }, [code]);

  const sendMove = useCallback(
    (move: unknown) => {
      setError(null);
      if (!send({ t: "move", move })) {
        setError("Still reconnecting — try that again in a moment");
      }
    },
    [send]
  );

  const requestRematch = useCallback(() => {
    send({ t: "rematch" });
  }, [send]);

  const pickGame = useCallback(
    (gameId: string) => {
      setError(null);
      if (!send({ t: "pick", gameId })) setError("Still reconnecting — try that again in a moment");
    },
    [send]
  );

  const chooseAnother = useCallback(() => {
    setError(null);
    send({ t: "choose" });
  }, [send]);

  const sendSignal = useCallback(
    (data: unknown) => {
      // Dropped silently while reconnecting: signalling retries on its own and
      // game traffic is stale by the time a socket comes back anyway.
      send({ t: "signal", data });
    },
    [send]
  );

  const onSignal = useCallback((handler: (from: Seat, data: unknown) => void) => {
    signalHandlers.current.add(handler);
    return () => {
      signalHandlers.current.delete(handler);
    };
  }, []);

  return {
    snapshot,
    connection,
    error,
    fatal,
    sendMove,
    requestRematch,
    pickGame,
    chooseAnother,
    sendSignal,
    onSignal,
  };
}
