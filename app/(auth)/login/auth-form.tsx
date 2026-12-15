"use client";

import { useActionState, useState } from "react";
import { authenticate, type AuthState } from "./actions";

type Mode = "sign-in" | "sign-up";

const field =
  "block min-h-11 w-full rounded-md border border-muted bg-surface px-3 text-base text-ink placeholder:text-muted";

export function AuthForm() {
  const [mode, setMode] = useState<Mode>("sign-in");
  const [showPassword, setShowPassword] = useState(false);
  const [state, formAction, pending] = useActionState<AuthState, FormData>(authenticate, {});
  const signUp = mode === "sign-up";

  return (
    <div>
      <h1 className="font-serif text-4xl font-semibold tracking-tight">
        {signUp ? "Create your account" : "Sign in"}
      </h1>
      <p className="mt-3 text-muted">
        {signUp ? "One account, just for you." : "Welcome back to the evening paper."}
      </p>

      <form action={formAction} className="mt-8 space-y-5" noValidate={false}>
        <input type="hidden" name="mode" value={mode} />

        <div>
          <label htmlFor="email" className="text-sm font-medium">
            Email
          </label>
          <input
            id="email"
            name="email"
            type="email"
            inputMode="email"
            autoComplete="username"
            autoCapitalize="none"
            spellCheck={false}
            required
            defaultValue={state.email}
            key={state.email /* keep the typed email after a failed attempt */}
            className={`${field} mt-2`}
          />
        </div>

        <div>
          <label htmlFor="password" className="text-sm font-medium">
            Password
          </label>
          <div className="relative mt-2">
            <input
              id="password"
              name="password"
              type={showPassword ? "text" : "password"}
              autoComplete={signUp ? "new-password" : "current-password"}
              minLength={signUp ? 8 : undefined}
              required
              aria-describedby={signUp ? "password-hint" : undefined}
              className={`${field} pr-20`}
            />
            <button
              type="button"
              onClick={() => setShowPassword((s) => !s)}
              aria-pressed={showPassword}
              aria-controls="password"
              className="absolute inset-y-0 right-0 inline-flex min-w-11 items-center px-3 text-sm text-muted hover:text-ink"
            >
              {showPassword ? "Hide" : "Show"}
            </button>
          </div>
          {signUp && (
            <p id="password-hint" className="mt-2 text-sm text-muted">
              At least 8 characters.
            </p>
          )}
        </div>

        {state.error && (
          <p role="alert" className="border-l-2 border-accent pl-3 text-sm">
            {state.error}
          </p>
        )}

        <button
          type="submit"
          disabled={pending}
          className="inline-flex min-h-11 w-full items-center justify-center rounded-md bg-ink px-4 font-medium text-bg disabled:opacity-60"
        >
          {pending ? "One moment…" : signUp ? "Create account" : "Sign in"}
        </button>
      </form>

      <p className="mt-6 text-sm text-muted">
        {signUp ? "Already have an account?" : "New here?"}{" "}
        <button
          type="button"
          onClick={() => setMode(signUp ? "sign-in" : "sign-up")}
          className="inline-flex min-h-11 items-center font-medium text-ink underline decoration-accent underline-offset-4"
        >
          {signUp ? "Sign in" : "Create an account"}
        </button>
      </p>
    </div>
  );
}
