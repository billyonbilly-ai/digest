"use server";

import { redirect } from "next/navigation";
import { requireUser } from "@/lib/auth/user";
import { config } from "@/lib/config";
import { isSensitiveLabel } from "@/lib/interests/infer";
import { forBrowser, lookUpAccount, parseXContext, readProfileAndInfer, type XContext } from "@/lib/interests/onboard";
import { isValidTime, isValidTimeZone, localDate, nextRunAt } from "@/lib/schedule";
import { parseHandle } from "@/lib/sources/types";
import { createAdminClient } from "@/lib/supabase/admin";

export type ActionResult<T = undefined> = { ok: true; data: T } | { ok: false; error: string };

const fail = (error: string) => ({ ok: false as const, error });
const done = <T,>(data: T) => ({ ok: true as const, data });

type Supa = Awaited<ReturnType<typeof requireUser>>["supabase"];

async function setStep(supabase: Supa, userId: string, step: 1 | 2 | 3 | 4) {
  const { error } = await supabase.from("profiles").update({ onboarding_step: step }).eq("id", userId);
  if (error) throw new Error(`Couldn't save your progress (${error.code}).`);
}

// --- Step 1: handle ---------------------------------------------------------

export async function saveHandle(input: string | null): Promise<ActionResult<{ handle: string | null }>> {
  const { supabase, userId } = await requireUser();
  let handle: string | null = null;
  if (input !== null) {
    handle = parseHandle(input);
    if (!handle) return fail("That doesn't look like an X handle. Use @name, name or a link to the profile.");
  }
  const { error } = await supabase.from("profiles").update({ x_handle: handle, onboarding_step: 2 }).eq("id", userId);
  if (error) return fail("Couldn't save your handle. Try again.");
  return done({ handle });
}

// --- Step 2: interests --------------------------------------------------------

/**
 * Reads X and infers interests, unless that was already done for this
 * handle. Safe to call again: it won't spend credits twice unless asked to
 * retry a failed read.
 */
export async function loadInterests(opts: { retry?: boolean } = {}): Promise<ActionResult<{ context: XContext; interests: InterestRow[] }>> {
  const { supabase, userId } = await requireUser();
  const { data: profile } = await supabase
    .from("profiles")
    .select("x_handle, timezone, x_context")
    .eq("id", userId)
    .single();
  if (!profile) return fail("Couldn't load your profile. Reload the page.");

  let context = parseXContext(profile.x_context);
  // A failed read is kept too: reading again costs credits, so it only
  // happens when the person asks (retry).
  const fresh = context && context.handle === profile.x_handle && !(opts.retry && context.status === "error");
  if (!fresh) {
    try {
      const reuse = context?.handle === profile.x_handle ? (context.pending ?? null) : null;
      context = await readProfileAndInfer(userId, profile.x_handle, profile.timezone, reuse);
    } catch (err) {
      console.error("Onboarding read failed", err instanceof Error ? err.message : err);
      return fail("Something went wrong reading your profile. Try again.");
    }
  }
  return done({ context: forBrowser(context!), interests: await listInterests(supabase) });
}

export type InterestRow = { id: string; label: string; weight: number; active: boolean; origin: string };

async function listInterests(supabase: Supa): Promise<InterestRow[]> {
  const { data } = await supabase
    .from("interests")
    .select("id, label, weight, active, origin")
    .order("weight", { ascending: false })
    .order("created_at", { ascending: true });
  return data ?? [];
}

export async function setInterestActive(id: string, active: boolean): Promise<ActionResult> {
  const { supabase } = await requireUser();
  const { error } = await supabase.from("interests").update({ active }).eq("id", id);
  return error ? fail("Couldn't save that. Try again.") : done(undefined);
}

export async function addInterest(label: string): Promise<ActionResult<InterestRow>> {
  const { supabase, userId } = await requireUser();
  const clean = label.trim().replace(/\s+/g, " ");
  if (clean.length < 2 || clean.length > 40) return fail("Use 2 to 40 characters.");
  if (isSensitiveLabel(clean)) return fail("Digest doesn't track personal topics like that. Try a news topic.");
  const { data, error } = await supabase
    .from("interests")
    .insert({ user_id: userId, label: clean, search_query: clean, weight: 3, origin: "manual", active: true })
    .select("id, label, weight, active, origin")
    .single();
  if (error?.code === "23505") return fail(`You already have "${clean}".`);
  if (error || !data) return fail("Couldn't add that. Try again.");
  return done(data);
}

export async function finishInterests(): Promise<ActionResult> {
  const { supabase, userId } = await requireUser();
  const { count } = await supabase.from("interests").select("id", { count: "exact", head: true }).eq("active", true);
  if ((count ?? 0) < 3) return fail("Pick at least 3 topics.");
  await setStep(supabase, userId, 3);
  return done(undefined);
}

// --- Step 3: accounts -------------------------------------------------------

export type AccountRow = { handle: string; displayName: string | null; avatarUrl: string | null };

export async function followAccount(account: AccountRow): Promise<ActionResult> {
  const { supabase, userId } = await requireUser();
  const handle = parseHandle(account.handle);
  if (!handle) return fail("That handle isn't valid.");
  const { error } = await supabase.from("followed_accounts").upsert(
    { user_id: userId, handle, display_name: account.displayName, avatar_url: account.avatarUrl },
    { onConflict: "user_id,handle", ignoreDuplicates: true },
  );
  if (error?.code === "23514") return fail(`You can follow up to ${config.x.maxAccounts} accounts. Uncheck one first.`);
  return error ? fail("Couldn't save that. Try again.") : done(undefined);
}

export async function unfollowAccount(handle: string): Promise<ActionResult> {
  const { supabase } = await requireUser();
  const { error } = await supabase.from("followed_accounts").delete().eq("handle", handle.toLowerCase());
  return error ? fail("Couldn't save that. Try again.") : done(undefined);
}

/** Checks a typed handle is a real public account, then follows it. */
export async function addAccount(input: string): Promise<ActionResult<AccountRow>> {
  const { supabase, userId } = await requireUser();
  const handle = parseHandle(input);
  if (!handle) return fail("That doesn't look like an X handle. Use @name, name or a profile link.");
  const { count } = await supabase.from("followed_accounts").select("id", { count: "exact", head: true });
  if ((count ?? 0) >= config.x.maxAccounts) return fail(`You can follow up to ${config.x.maxAccounts} accounts. Uncheck one first.`);
  const { data: profile } = await supabase.from("profiles").select("timezone").eq("id", userId).single();
  const found = await lookUpAccount(userId, handle, profile?.timezone ?? config.digest.defaultTimezone);
  if (!found.ok) return fail(found.error);
  const account = { handle, displayName: found.profile.name, avatarUrl: found.profile.avatarUrl };
  const saved = await followAccount(account);
  return saved.ok ? done(account) : saved;
}

export async function finishAccounts(): Promise<ActionResult> {
  const { supabase, userId } = await requireUser();
  await setStep(supabase, userId, 4);
  return done(undefined);
}

// --- Step 4: time -------------------------------------------------------------

export async function finishOnboarding(input: { time: string; timezone: string }): Promise<ActionResult> {
  const { supabase, userId } = await requireUser();
  if (!isValidTime(input.time)) return fail("Pick a time.");
  if (!isValidTimeZone(input.timezone)) return fail("That time zone isn't recognised. Pick one from the list.");

  const { error } = await supabase
    .from("profiles")
    .update({ digest_time: input.time, timezone: input.timezone, onboarding_step: 4 })
    .eq("id", userId);
  if (error) return fail("Couldn't save your time. Try again.");

  // Server-owned fields: schedule, completion and today's first digest.
  const admin = createAdminClient();
  const now = new Date();
  const finish = await admin
    .from("profiles")
    .update({ onboarded_at: now.toISOString(), next_run_at: nextRunAt(input.timezone, input.time, now).toISOString() })
    .eq("id", userId);
  if (finish.error) return fail("Couldn't finish setting up. Try again.");

  const first = await admin
    .from("digests")
    .upsert(
      { user_id: userId, digest_date: localDate(input.timezone, now), kind: "manual", status: "pending" },
      { onConflict: "user_id,digest_date", ignoreDuplicates: true },
    );
  if (first.error) return fail("You're set up, but the first digest couldn't be queued. It will arrive at your digest time.");

  redirect("/");
}

export async function goToStep(step: 1 | 2 | 3): Promise<void> {
  const { supabase, userId } = await requireUser();
  await setStep(supabase, userId, step);
}
