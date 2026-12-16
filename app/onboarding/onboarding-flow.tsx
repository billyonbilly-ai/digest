"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { AccountPicker, type PickableAccount } from "@/components/account-picker";
import { InterestBubbles } from "@/components/interest-bubbles";
import { SchedulePicker, useDetectedTimeZone } from "@/components/schedule-picker";
import type { XContext } from "@/lib/interests/onboard";
import {
  addAccount,
  addInterest,
  finishAccounts,
  finishInterests,
  finishOnboarding,
  followAccount,
  goToStep,
  loadInterests,
  saveHandle,
  setInterestActive,
  unfollowAccount,
  type InterestRow,
} from "./actions";

type Step = 1 | 2 | 3 | 4;
type Followed = { handle: string; name: string | null };

export type OnboardingState = {
  step: Step;
  handle: string | null;
  context: XContext | null;
  interests: InterestRow[];
  followed: Followed[];
  time: string;
  timeZone: string;
  maxAccounts: number;
};

const STEPS = ["Your X handle", "Your interests", "Accounts", "Digest time"];

function Progress({ step }: { step: Step }) {
  return (
    <div>
      <p className="text-sm text-muted">
        Step {step} of 4 <span aria-hidden="true">·</span> {STEPS[step - 1]}
      </p>
      <ol className="mt-3 grid grid-cols-4 gap-1.5" aria-hidden="true">
        {STEPS.map((label, i) => (
          <li key={label} className={`h-1 rounded-full ${i < step ? "bg-accent" : "bg-rule"}`} />
        ))}
      </ol>
    </div>
  );
}

const primary =
  "inline-flex min-h-11 w-full items-center justify-center rounded-md bg-ink px-4 font-medium text-bg disabled:opacity-60";
const secondary = "inline-flex min-h-11 items-center text-sm font-medium text-muted underline-offset-4 hover:text-ink hover:underline";

function Alert({ children }: { children: React.ReactNode }) {
  return (
    <p role="alert" className="mt-4 border-l-2 border-accent pl-3 text-sm">
      {children}
    </p>
  );
}

export function OnboardingFlow({ initial }: { initial: OnboardingState }) {
  const [step, setStep] = useState<Step>(initial.step);
  const [handleInput, setHandleInput] = useState(initial.handle ? `@${initial.handle}` : "");
  const [handle, setHandle] = useState(initial.handle);
  const [context, setContext] = useState(initial.context);
  const [interests, setInterests] = useState(initial.interests);
  const [followed, setFollowed] = useState(initial.followed);
  const [time, setTime] = useState(initial.time);
  const [chosenZone, setChosenZone] = useState<string | null>(null);
  const detectedZone = useDetectedTimeZone();
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const [reading, setReading] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const headingRef = useRef<HTMLHeadingElement>(null);

  // A new account starts with the default zone; prefer the device's zone
  // until the person picks one.
  const timeZone = chosenZone ?? (initial.timeZone === "Africa/Lagos" && detectedZone ? detectedZone : initial.timeZone);

  const go = (next: Step) => {
    setError(null);
    setStep(next);
    requestAnimationFrame(() => headingRef.current?.focus());
  };

  // Entering step 2 without a reading (for example after a reload): read now.
  const readStarted = useRef(false);
  useEffect(() => {
    if (step !== 2 || context || readStarted.current) return;
    readStarted.current = true;
    setReading(true);
    loadInterests().then((r) => {
      setReading(false);
      readStarted.current = false;
      if (r.ok) {
        setContext(r.data.context);
        setInterests(r.data.interests);
      } else setError(r.error);
    });
  }, [step, context, attempt]);

  const submitHandle = (value: string | null) =>
    startTransition(async () => {
      const r = await saveHandle(value);
      if (!r.ok) return setError(r.error);
      if (r.data.handle !== handle || !context) setContext(null);
      setHandle(r.data.handle);
      go(2);
    });

  const suggestions: PickableAccount[] = (() => {
    const active = new Set(interests.filter((i) => i.active).map((i) => i.label));
    return (context?.suggestions ?? [])
      .map((s) => ({ ...s, interests: s.interests.filter((l) => active.has(l)) }))
      .filter((s) => s.interests.length > 0 || followed.some((f) => f.handle === s.handle))
      .sort(
        (a, b) =>
          // Followed but matching no chosen topic (added by hand): on top, where it was added.
          Number(b.interests.length === 0) - Number(a.interests.length === 0) ||
          b.interests.length - a.interests.length ||
          b.followers - a.followers,
      )
      .slice(0, 40);
  })();

  return (
    <div>
      <Progress step={step} />

      {step === 1 && (
        <section className="mt-10" aria-labelledby="step-heading">
          <h1 id="step-heading" ref={headingRef} tabIndex={-1} className="font-serif text-4xl font-semibold tracking-tight">
            What’s your X handle?
          </h1>
          <p className="mt-3 text-muted">
            Digest reads only public information to learn what you follow. No X login needed.
          </p>
          <form
            className="mt-8"
            onSubmit={(e) => {
              e.preventDefault();
              submitHandle(handleInput);
            }}
          >
            <label htmlFor="x-handle" className="text-sm font-medium">
              X handle
            </label>
            <input
              id="x-handle"
              value={handleInput}
              onChange={(e) => {
                setHandleInput(e.target.value);
                setError(null);
              }}
              placeholder="@yourname or a profile link"
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              required
              className="mt-2 block min-h-11 w-full rounded-md border border-muted bg-surface px-3 text-base text-ink placeholder:text-muted"
            />
            {error && <Alert>{error}</Alert>}
            <button type="submit" disabled={pending} className={`${primary} mt-6`}>
              {pending ? "Saving…" : "Continue"}
            </button>
          </form>
          <button type="button" onClick={() => submitHandle(null)} disabled={pending} className={`${secondary} mt-4`}>
            Skip, I’ll pick topics myself
          </button>
        </section>
      )}

      {step === 2 && (
        <section className="mt-10" aria-labelledby="step-heading" aria-busy={reading}>
          <h1 id="step-heading" ref={headingRef} tabIndex={-1} className="font-serif text-4xl font-semibold tracking-tight">
            Your interests
          </h1>
          {!context && error && !reading ? null : reading || !context ? (
            <p className="mt-3 text-muted" role="status">
              {handle
                ? `Reading @${handle}'s public profile, follows and posts. This takes about half a minute.`
                : "Getting a starter set of topics ready."}
            </p>
          ) : (
            <>
              <p className="mt-3 text-muted">Tap to choose. The bigger the bubble, the more it looks like you.</p>
              {context.note && (
                <p className="mt-4 border-l-2 border-accent pl-3 text-sm" role="status">
                  {context.note}
                </p>
              )}
              {context.status === "error" && handle && (
                <button
                  type="button"
                  disabled={reading}
                  onClick={() => {
                    setError(null);
                    setReading(true);
                    loadInterests({ retry: true }).then((r) => {
                      setReading(false);
                      if (r.ok) {
                        setContext(r.data.context);
                        setInterests(r.data.interests);
                      } else setError(r.error);
                    });
                  }}
                  className={`${secondary} mt-2`}
                >
                  Try reading @{handle} again
                </button>
              )}
              <div className="mt-8">
                <InterestBubbles
                  bubbles={interests}
                  onToggle={async (id, active) => {
                    setInterests((all) => all.map((i) => (i.id === id ? { ...i, active } : i)));
                    const r = await setInterestActive(id, active);
                    if (!r.ok) setInterests((all) => all.map((i) => (i.id === id ? { ...i, active: !active } : i)));
                    return r.ok ? null : r.error;
                  }}
                  onAdd={async (label) => {
                    const r = await addInterest(label);
                    if (!r.ok) return r.error;
                    setInterests((all) => [...all, r.data]);
                    return null;
                  }}
                />
              </div>
              {error && <Alert>{error}</Alert>}
              <button
                type="button"
                disabled={pending}
                onClick={() =>
                  startTransition(async () => {
                    const r = await finishInterests();
                    if (r.ok) go(3);
                    else setError(r.error);
                  })
                }
                className={`${primary} mt-10`}
              >
                Continue
              </button>
            </>
          )}
          {!context && error && !reading && (
            <>
              <Alert>{error}</Alert>
              <button
                type="button"
                onClick={() => {
                  setError(null);
                  setAttempt((n) => n + 1);
                }}
                className={`${primary} mt-6`}
              >
                Try again
              </button>
            </>
          )}
          <button type="button" onClick={() => startTransition(async () => { await goToStep(1); go(1); })} className={`${secondary} mt-4`}>
            Back
          </button>
        </section>
      )}

      {step === 3 && (
        <section className="mt-10" aria-labelledby="step-heading">
          <h1 id="step-heading" ref={headingRef} tabIndex={-1} className="font-serif text-4xl font-semibold tracking-tight">
            Accounts to follow
          </h1>
          <p className="mt-3 text-muted">
            Their posts from the last day go into your digest. Pick up to {initial.maxAccounts}.
          </p>
          <div className="mt-8">
            <AccountPicker
              suggestions={suggestions}
              followed={followed}
              max={initial.maxAccounts}
              onToggle={async (account, follow) => {
                // Functional updates: quick taps must not overwrite each other.
                const set = (on: boolean) =>
                  setFollowed((all) => {
                    const rest = all.filter((f) => f.handle !== account.handle);
                    return on ? [...rest, { handle: account.handle, name: account.name }] : rest;
                  });
                set(follow);
                const r = follow
                  ? await followAccount({ handle: account.handle, displayName: account.name, avatarUrl: null })
                  : await unfollowAccount(account.handle);
                if (!r.ok) set(!follow);
                return r.ok ? null : r.error;
              }}
              onAdd={async (input) => {
                const r = await addAccount(input);
                if (!r.ok) return r.error;
                setFollowed((all) => (all.some((f) => f.handle === r.data.handle) ? all : [...all, { handle: r.data.handle, name: r.data.displayName }]));
                return null;
              }}
            />
          </div>
          {error && <Alert>{error}</Alert>}
          <button
            type="button"
            disabled={pending}
            onClick={() =>
              startTransition(async () => {
                const r = await finishAccounts();
                if (r.ok) go(4);
                else setError(r.error);
              })
            }
            className={`${primary} mt-10`}
          >
            {followed.length ? "Continue" : "Continue without accounts"}
          </button>
          <button type="button" onClick={() => startTransition(async () => { await goToStep(2); go(2); })} className={`${secondary} mt-4`}>
            Back
          </button>
        </section>
      )}

      {step === 4 && (
        <section className="mt-10" aria-labelledby="step-heading">
          <h1 id="step-heading" ref={headingRef} tabIndex={-1} className="font-serif text-4xl font-semibold tracking-tight">
            When should it arrive?
          </h1>
          <p className="mt-3 text-muted">One digest a day, at this time. Then it’s done until tomorrow.</p>
          <form
            className="mt-8"
            onSubmit={(e) => {
              e.preventDefault();
              startTransition(async () => {
                const r = await finishOnboarding({ time, timezone: timeZone });
                if (r && !r.ok) setError(r.error);
              });
            }}
          >
            <SchedulePicker time={time} timeZone={timeZone} onTime={setTime} onTimeZone={setChosenZone} />
            {error && <Alert>{error}</Alert>}
            <button type="submit" disabled={pending} className={`${primary} mt-10`}>
              {pending ? "Setting up…" : "Write my first digest now"}
            </button>
          </form>
          <button type="button" onClick={() => startTransition(async () => { await goToStep(3); go(3); })} className={`${secondary} mt-4`}>
            Back
          </button>
        </section>
      )}
    </div>
  );
}
