"use client";

import { createAuthClient } from "better-auth/react";

/**
 * Browser-side auth. Same origin as the app, so no baseURL is needed — the
 * client defaults to /api/auth on the current host.
 */
export const authClient = createAuthClient();

export const { signIn, signUp, signOut, useSession } = authClient;
