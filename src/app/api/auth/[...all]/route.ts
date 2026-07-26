import { toNextJsHandler } from "better-auth/next-js";
import { getAuth } from "@/server/auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Better Auth's whole surface — sign-up, sign-in, sign-out, session — mounted
 * under /api/auth. The handlers are resolved per request rather than at module
 * scope so a build without DATABASE_URL doesn't try to construct the pool.
 */
export async function GET(request: Request) {
  return toNextJsHandler(getAuth()).GET(request);
}

export async function POST(request: Request) {
  return toNextJsHandler(getAuth()).POST(request);
}
