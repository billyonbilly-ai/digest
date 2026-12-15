"use client";

import { useState, useTransition } from "react";

export type PickableAccount = { handle: string; name: string; bio: string; interests: string[] };

export function AccountPicker({
  suggestions,
  followed,
  max,
  onToggle,
  onAdd,
}: {
  suggestions: PickableAccount[];
  /** Handles currently followed, lowercase. */
  followed: { handle: string; name: string | null }[];
  max: number;
  onToggle: (account: PickableAccount, follow: boolean) => Promise<string | null>;
  onAdd: (input: string) => Promise<string | null>;
}) {
  const [draft, setDraft] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [adding, startAdding] = useTransition();
  const followedSet = new Set(followed.map((f) => f.handle));
  const suggested = new Set(suggestions.map((s) => s.handle));
  // Accounts added by hand (not in the suggestions) are listed first.
  const added: PickableAccount[] = followed
    .filter((f) => !suggested.has(f.handle))
    .map((f) => ({ handle: f.handle, name: f.name ?? f.handle, bio: "", interests: [] }));
  const rows = [...added, ...suggestions];
  const full = followed.length >= max;

  return (
    <div>
      <p className="text-sm text-muted" aria-live="polite">
        <span className="font-medium text-ink">{followed.length}</span> of {max} accounts
      </p>

      <form
        className="mt-5"
        onSubmit={(e) => {
          e.preventDefault();
          if (!draft.trim()) return;
          startAdding(async () => {
            const err = await onAdd(draft);
            setError(err);
            if (!err) setDraft("");
          });
        }}
      >
        <label htmlFor="add-account" className="text-sm font-medium">
          Add any account
        </label>
        <div className="mt-2 flex gap-2">
          <input
            id="add-account"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            placeholder="@handle"
            disabled={full}
            className="block min-h-11 w-full rounded-md border border-muted bg-surface px-3 text-base text-ink placeholder:text-muted disabled:opacity-50"
          />
          <button
            type="submit"
            disabled={adding || full || !draft.trim()}
            className="inline-flex min-h-11 shrink-0 items-center rounded-md border border-ink px-4 text-sm font-medium disabled:opacity-50"
          >
            {adding ? "Checking…" : "Add"}
          </button>
        </div>
      </form>
      {error && (
        <p role="alert" className="mt-3 border-l-2 border-accent pl-3 text-sm">
          {error}
        </p>
      )}

      {rows.length > 0 ? (
        <fieldset className="mt-8">
          <legend className="text-sm font-medium">
            {suggestions.length ? "From the accounts you follow" : "Your accounts"}
          </legend>
          <ul className="mt-2 divide-y divide-rule border-y border-rule">
            {rows.map((a) => {
              const checked = followedSet.has(a.handle);
              const id = `acct-${a.handle}`;
              return (
                <li key={a.handle}>
                  <label htmlFor={id} className="flex min-h-11 cursor-pointer items-start gap-3 py-3">
                    <input
                      id={id}
                      type="checkbox"
                      checked={checked}
                      disabled={!checked && full}
                      onChange={async (e) => setError(await onToggle(a, e.target.checked))}
                      className="mt-1 size-5 shrink-0 accent-[var(--accent)]"
                    />
                    <span className="min-w-0">
                      <span className="block font-medium">
                        {a.name} <span className="font-normal text-muted">@{a.handle}</span>
                      </span>
                      {a.bio && <span className="mt-0.5 block text-sm text-muted">{a.bio}</span>}
                      {a.interests.length > 0 && (
                        <span className="mt-1 block text-xs text-muted">{a.interests.join(" · ")}</span>
                      )}
                    </span>
                  </label>
                </li>
              );
            })}
          </ul>
        </fieldset>
      ) : (
        <p className="mt-8 text-muted">No suggestions yet. Add accounts by handle above, or skip: news alone works too.</p>
      )}
    </div>
  );
}
