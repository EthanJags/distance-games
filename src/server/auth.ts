import { betterAuth } from "better-auth";
import { getPool } from "./db";

/**
 * Better Auth, wired to the same Postgres pool the history tables live in.
 *
 * Email and password only. Distance Games has no email delivery, so requiring
 * verification would strand every new account — accounts exist purely to attach
 * a game history to a person, and the games themselves stay open to anyone with
 * a link. Add an OAuth provider here when there are credentials to hand it.
 */

function baseUrl(): string {
  if (process.env.BETTER_AUTH_URL) return process.env.BETTER_AUTH_URL;
  if (process.env.VERCEL_PROJECT_PRODUCTION_URL) {
    return `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}`;
  }
  if (process.env.VERCEL_URL) return `https://${process.env.VERCEL_URL}`;
  return "http://localhost:3000";
}

/**
 * Cached as the concrete inferred instance, not the widened
 * `ReturnType<typeof betterAuth>` — the widened form loses the options generic
 * and stops being assignable to the handlers that consume it.
 */
type AuthInstance = ReturnType<typeof build>;

const globalForAuth = globalThis as unknown as { __dgAuth?: AuthInstance };

function build() {
  return betterAuth({
    database: getPool(),
    baseURL: baseUrl(),
    secret: process.env.BETTER_AUTH_SECRET,
    emailAndPassword: {
      enabled: true,
      requireEmailVerification: false,
      minPasswordLength: 8,
    },
    // The dev WebSocket server runs on its own port and must be able to present
    // the same session cookie the app set on :3000.
    trustedOrigins: [
      "http://localhost:3000",
      "http://localhost:3001",
      "http://127.0.0.1:3000",
    ],
  });
}

/** Cached across HMR for the same reason the pool is. */
export function getAuth(): AuthInstance {
  const cached = globalForAuth.__dgAuth;
  if (cached) return cached;
  const created = build();
  globalForAuth.__dgAuth = created;
  return created;
}

/**
 * Module-level handle. Safe to evaluate at build time — `betterAuth()` only
 * builds a config object and `new Pool()` doesn't dial — and the Better Auth
 * CLI requires an export named `auth` to read the schema off.
 */
export const auth = getAuth();

export type SessionUser = { id: string; name: string; email: string };

/**
 * Resolves the signed-in user from raw request headers, or null. Used by the
 * HTTP routes and by the WebSocket upgrade — the socket never trusts a user id
 * sent in a client message, because a client can claim to be anyone.
 */
export async function userFromHeaders(headers: Headers): Promise<SessionUser | null> {
  try {
    const session = await getAuth().api.getSession({ headers });
    if (!session?.user) return null;
    return {
      id: session.user.id,
      name: session.user.name,
      email: session.user.email,
    };
  } catch (err) {
    console.error("[auth] session lookup failed", (err as Error).message);
    return null;
  }
}

/** Builds a Headers object from a Node-style header bag (the WS upgrade request). */
export function headersFromNode(raw: Record<string, string | string[] | undefined>): Headers {
  const headers = new Headers();
  for (const [key, value] of Object.entries(raw)) {
    if (value === undefined) continue;
    headers.set(key, Array.isArray(value) ? value.join("; ") : value);
  }
  return headers;
}
