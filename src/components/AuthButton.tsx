"use client";

import { useState } from "react";
import { AuthDialog, type AuthMode } from "@/components/AuthDialog";
import { signOut, useSession } from "@/lib/auth-client";

/**
 * The top-right account control. Signed out it's a button that opens the
 * dialog; signed in it's the account name with a way out. Deliberately small —
 * accounts are a side feature here, not the point of the page.
 */
export function AuthButton({ defaultName }: { defaultName: string }) {
  const { data: session, isPending } = useSession();
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<AuthMode>("in");
  const user = session?.user ?? null;

  function openWith(next: AuthMode) {
    setMode(next);
    setOpen(true);
  }

  if (isPending) {
    // Reserve the space so the masthead doesn't jump when the session lands.
    return <span className="eyebrow">···</span>;
  }

  if (user) {
    return (
      <div className="flex items-center gap-3">
        <a
          href="#record"
          className="eyebrow max-w-[10rem] truncate text-[var(--ink)] hover:text-[var(--p1)]"
          title={user.email}
        >
          {user.name || user.email}
        </a>
        <button
          type="button"
          onClick={() => {
            void signOut();
          }}
          className="press border-2 border-[var(--ink)] px-2.5 py-1 text-[0.6875rem] font-semibold uppercase tracking-[0.12em] hover:bg-[var(--accent)]"
        >
          Sign out
        </button>
      </div>
    );
  }

  /*
    Two buttons, weighted. Signing up is the action we want from a new visitor,
    so it takes the filled treatment; logging in is for people who already have
    an account and know to look for it.
  */
  const small =
    "press border-2 border-[var(--ink)] px-3 py-1.5 text-[0.6875rem] font-semibold uppercase tracking-[0.12em]";

  return (
    <>
      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={() => openWith("in")}
          className={`${small} bg-transparent text-[var(--ink)] hover:bg-[var(--accent)]`}
        >
          Log in
        </button>
        <button
          type="button"
          onClick={() => openWith("up")}
          className={`${small} block-shadow-sm bg-[var(--ink)] text-[var(--paper)] hover:bg-[var(--p1)]`}
        >
          Sign up
        </button>
      </div>
      <AuthDialog
        open={open}
        onClose={() => setOpen(false)}
        mode={mode}
        onModeChange={setMode}
        defaultName={defaultName}
      />
    </>
  );
}
