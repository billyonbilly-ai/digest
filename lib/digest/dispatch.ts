// Dispatch: turn "this person's digest time has passed" into exactly one
// digests row per local day, and move next_run_at to the next occurrence.
// Safe to run twice, or twice at once: the row insert relies on the unique
// (user_id, digest_date) constraint and the move is a compare-and-set.
import { localDate, nextRunAt } from "@/lib/schedule";

export type DueProfile = { id: string; timezone: string; digestTime: string; nextRunAt: string };

export interface DispatchStore {
  /** Onboarded profiles with next_run_at <= now. */
  dueProfiles(now: Date): Promise<DueProfile[]>;
  /** Inserts a pending scheduled digest; false when that day already has one. */
  insertDigest(userId: string, digestDate: string): Promise<boolean>;
  /** Sets next_run_at only if it still equals `expected`; false if someone else moved it. */
  advance(userId: string, expected: string, next: string): Promise<boolean>;
}

export type DispatchResult = { created: number; advanced: number; skipped: number };

export async function dispatchDue(store: DispatchStore, now: Date): Promise<DispatchResult> {
  const result: DispatchResult = { created: 0, advanced: 0, skipped: 0 };
  for (const p of await store.dueProfiles(now)) {
    // The digest belongs to the local day it was due, even if dispatch is late.
    const due = new Date(p.nextRunAt);
    if (await store.insertDigest(p.id, localDate(p.timezone, due))) result.created += 1;
    else result.skipped += 1;
    // After downtime, skip straight to the next future occurrence: one digest, not a backlog.
    const next = nextRunAt(p.timezone, p.digestTime.slice(0, 5), now).toISOString();
    if (await store.advance(p.id, p.nextRunAt, next)) result.advanced += 1;
  }
  return result;
}
