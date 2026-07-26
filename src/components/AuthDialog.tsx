"use client";

import { useEffect, useId, useRef, useState } from "react";
import { Button, Eyebrow } from "@/components/ui";
import { signIn, signUp } from "@/lib/auth-client";

/*
  The sign-in dialog.

  Built on <dialog> so the browser owns the hard parts — focus trapping, the top
  layer, Escape to close, inertness of the page behind. The backdrop is styled
  through ::backdrop in globals.css.
*/

export type AuthMode = "in" | "up";

export function AuthDialog({
  open,
  onClose,
  mode,
  onModeChange,
  defaultName,
}: {
  open: boolean;
  onClose: () => void;
  /** Controlled by the caller, so "Log in" and "Sign up" can open the same dialog. */
  mode: AuthMode;
  onModeChange: (mode: AuthMode) => void;
  defaultName: string;
}) {
  const ref = useRef<HTMLDialogElement | null>(null);
  /*
    The page mounts this dialog more than once — once in the masthead, once in
    the record section. Hard-coded ids would collide, and a duplicate `for`
    target silently points a label at the wrong instance's input.
  */
  const uid = useId();
  const titleId = `auth-title-${uid}`;
  const emailId = `auth-email-${uid}`;
  const passwordId = `auth-password-${uid}`;

  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Drive the real dialog from the `open` prop, and keep React in step when the
  // browser closes it for us (Escape, or a backdrop click).
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (open && !el.open) el.showModal();
    if (!open && el.open) el.close();
  }, [open]);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const handle = () => onClose();
    el.addEventListener("close", handle);
    return () => el.removeEventListener("close", handle);
  }, [onClose]);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const result =
        mode === "up"
          ? await signUp.email({
              email: email.trim(),
              password,
              name: defaultName.trim() || email.trim().split("@")[0] || "Player",
            })
          : await signIn.email({ email: email.trim(), password });

      if (result.error) {
        setError(result.error.message ?? "That didn't work — check your details.");
        return;
      }
      setPassword("");
      onClose();
    } catch {
      setError("Could not reach the server. Try again.");
    } finally {
      setBusy(false);
    }
  }

  const field =
    "w-full border-2 border-[var(--ink)] bg-[var(--card)] px-3 py-2.5 text-[var(--ink)] " +
    "placeholder:text-[var(--muted)] focus:bg-[var(--accent-soft)]";

  return (
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      /*
        `m-auto` restores the centring the UA stylesheet gives <dialog>.
        Tailwind's preflight zeroes margin on every element, which silently
        parks the modal in the top-left corner without it.
      */
      className="m-auto w-[min(26rem,calc(100vw-2rem))] border-2 border-[var(--ink)] bg-[var(--card)] p-0 text-[var(--ink)] block-shadow backdrop:bg-[rgba(20,19,16,0.55)]"
      onClick={(e) => {
        // Clicking the backdrop closes. The dialog element itself is the click
        // target only when the click landed outside the form's box.
        if (e.target === ref.current) onClose();
      }}
    >
      <div className="flex items-center justify-between gap-4 border-b-2 border-[var(--ink)] px-5 py-3">
        <Eyebrow className="text-[var(--ink)]">
          <span id={titleId}>{mode === "in" ? "Sign in" : "Create account"}</span>
        </Eyebrow>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close"
          className="press border-2 border-[var(--ink)] px-2 py-0.5 text-sm leading-none hover:bg-[var(--accent)]"
        >
          ✕
        </button>
      </div>

      <form onSubmit={submit} className="flex flex-col gap-3 p-5">
        <p className="text-sm leading-[1.6] text-[var(--muted)]">
          Accounts only keep your game history. You never need one to play.
        </p>

        <div className="flex">
          {(["in", "up"] as const).map((m) => (
            <button
              key={m}
              type="button"
              onClick={() => {
                onModeChange(m);
                setError(null);
              }}
              aria-pressed={mode === m}
              className={`press flex-1 border-2 border-[var(--ink)] px-3 py-2 text-sm font-semibold uppercase tracking-[0.1em] ${
                mode === m
                  ? "bg-[var(--ink)] text-[var(--paper)]"
                  : "bg-[var(--card)] text-[var(--ink)] hover:bg-[var(--accent)]"
              } ${m === "up" ? "border-l-0" : ""}`}
            >
              {m === "in" ? "Sign in" : "Sign up"}
            </button>
          ))}
        </div>

        <label className="eyebrow block text-[var(--ink)]" htmlFor={emailId}>
          Email
        </label>
        <input
          id={emailId}
          type="email"
          autoComplete="email"
          required
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          placeholder="you@example.com"
          className={`-mt-2 ${field}`}
        />

        <label className="eyebrow block text-[var(--ink)]" htmlFor={passwordId}>
          Password
        </label>
        <input
          id={passwordId}
          type="password"
          autoComplete={mode === "up" ? "new-password" : "current-password"}
          required
          minLength={8}
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          placeholder={mode === "up" ? "At least 8 characters" : "••••••••"}
          className={`-mt-2 ${field}`}
        />

        {error ? (
          <p role="alert">
            <span className="inline-block bg-[var(--p0)] px-3 py-1.5 text-sm font-medium text-white">
              {error}
            </span>
          </p>
        ) : null}

        <div className="mt-1">
          <Button type="submit" disabled={busy} className="w-full">
            {busy ? "Working…" : mode === "up" ? "Create account" : "Sign in"}
          </Button>
        </div>
      </form>
    </dialog>
  );
}
