import { Pool } from "pg";

/**
 * The Postgres pool, shared by Better Auth and by our own history queries so
 * one process holds one set of connections.
 *
 * Constructed lazily and cached on globalThis: `next dev` re-evaluates modules
 * on every save, and a fresh Pool per save would leak connections until Neon
 * refused them. Note that `new Pool()` does not connect — it dials on first
 * query — so this is safe to evaluate at build time with no DATABASE_URL set.
 */

const globalForDb = globalThis as unknown as { __dgPool?: Pool };

export function getPool(): Pool {
  if (globalForDb.__dgPool) return globalForDb.__dgPool;

  const pool = new Pool({
    connectionString: process.env.DATABASE_URL,
    // Neon's pooled endpoint terminates idle connections itself; keep our own
    // ceiling low so many serverless instances don't exhaust the pool together.
    max: 5,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 10_000,
  });

  // Without this an idle-client error becomes an unhandled 'error' event and
  // takes the whole process down.
  pool.on("error", (err) => console.error("[db] idle client error", err.message));

  globalForDb.__dgPool = pool;
  return pool;
}

export function hasDatabase(): boolean {
  return Boolean(process.env.DATABASE_URL);
}
