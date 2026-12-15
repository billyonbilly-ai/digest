"use client";

import { useRef, useState, useTransition } from "react";

export type Bubble = { id: string; label: string; weight: number; active: boolean };

// Size follows weight; every size keeps a 44px touch target.
const SIZES: Record<number, string> = {
  1: "min-h-11 px-3.5 text-sm",
  2: "min-h-11 px-4 text-[0.95rem]",
  3: "min-h-12 px-4 text-base",
  4: "min-h-13 px-5 text-lg",
  5: "min-h-14 px-5.5 text-xl",
};

const reducedMotion = () =>
  typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/** A short spring on tap, done with the Web Animations API. */
function spring(el: HTMLElement | null) {
  if (!el || reducedMotion()) return;
  el.animate(
    [
      { transform: "scale(1)" },
      { transform: "scale(0.93)", offset: 0.25 },
      { transform: "scale(1.05)", offset: 0.6 },
      { transform: "scale(0.995)", offset: 0.82 },
      { transform: "scale(1)" },
    ],
    { duration: 420, easing: "cubic-bezier(0.22, 1, 0.36, 1)" },
  );
}

function Check() {
  return (
    <svg aria-hidden="true" viewBox="0 0 16 16" className="size-[0.9em] shrink-0">
      <path d="M3 8.5l3.2 3L13 4.5" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/**
 * Alternates heavy and light bubbles so sizes mix in the wrapped rows
 * instead of the biggest stacking one per line. Order depends only on the
 * list, never on selection, so nothing jumps when tapped; new ones go last.
 */
function mix(bubbles: Bubble[]): Bubble[] {
  const byWeight = [...bubbles].sort((a, b) => b.weight - a.weight);
  const out: Bubble[] = [];
  let lo = 0;
  let hi = byWeight.length - 1;
  while (lo <= hi) {
    out.push(byWeight[lo++]!);
    if (lo <= hi) out.push(byWeight[hi--]!);
  }
  return out;
}

export function InterestBubbles({
  bubbles,
  onToggle,
  onAdd,
}: {
  bubbles: Bubble[];
  onToggle: (id: string, active: boolean) => Promise<string | null>;
  onAdd: (label: string) => Promise<string | null>;
}) {
  const refs = useRef(new Map<string, HTMLButtonElement>());
  const [draft, setDraft] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [adding, startAdding] = useTransition();
  const selected = bubbles.filter((b) => b.active).length;
  const ordered = mix(bubbles);

  return (
    <div>
      <p className="text-sm text-muted" aria-live="polite">
        {selected} selected
      </p>
      <div role="group" aria-label="Topics" className="mt-4 flex flex-wrap items-center gap-2.5">
        {ordered.map((b, i) => (
          <button
            key={b.id}
            ref={(el) => {
              if (el) refs.current.set(b.id, el);
              else refs.current.delete(b.id);
            }}
            type="button"
            aria-pressed={b.active}
            onClick={async () => {
              spring(refs.current.get(b.id) ?? null);
              setError(await onToggle(b.id, !b.active));
            }}
            style={{ animationDelay: `${Math.min(i, 20) * 40}ms` }}
            className={`bubble-settle inline-flex items-center gap-1.5 rounded-full border-2 font-serif leading-tight transition-colors ${
              SIZES[b.weight] ?? SIZES[3]
            } ${
              b.active
                ? "border-ink bg-ink font-semibold text-bg"
                : "border-dashed border-muted bg-transparent text-ink hover:border-solid hover:border-ink"
            }`}
          >
            {b.active && <Check />}
            {b.label}
          </button>
        ))}
      </div>

      <form
        className="mt-8"
        onSubmit={(e) => {
          e.preventDefault();
          const label = draft.trim();
          if (!label) return;
          startAdding(async () => {
            const err = await onAdd(label);
            setError(err);
            if (!err) setDraft("");
          });
        }}
      >
        <label htmlFor="add-interest" className="text-sm font-medium">
          Add your own
        </label>
        <div className="mt-2 flex gap-2">
          <input
            id="add-interest"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            maxLength={40}
            autoComplete="off"
            placeholder="e.g. Arsenal, Lagos property"
            className="block min-h-11 w-full rounded-md border border-muted bg-surface px-3 text-base text-ink placeholder:text-muted"
          />
          <button
            type="submit"
            disabled={adding || !draft.trim()}
            className="inline-flex min-h-11 shrink-0 items-center rounded-md border border-ink px-4 text-sm font-medium disabled:opacity-50"
          >
            {adding ? "Adding…" : "Add"}
          </button>
        </div>
      </form>
      {error && (
        <p role="alert" className="mt-3 border-l-2 border-accent pl-3 text-sm">
          {error}
        </p>
      )}
    </div>
  );
}
