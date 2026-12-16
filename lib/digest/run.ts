// The digest job, end to end: dispatch due people, claim one pending job at
// a time, gather → clean → write → check → save. Used by the cron route and
// by `npm run digest:run`.
import "@/lib/server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { config } from "@/lib/config";
import { ApiError } from "@google/genai";
import { GeminiCapReached, GeminiOutOfTime, type ModelRole } from "@/lib/gemini";
import { localDate } from "@/lib/schedule";
import { createXProvider } from "@/lib/sources";
import { PRICING } from "@/lib/sources/twitterapi";
import type { SourceItem } from "@/lib/sources/types";
import { createAdminClient } from "@/lib/supabase/admin";
import type { Database, Json } from "@/lib/supabase/database.types";
import { dbMeter, remainingUnits } from "@/lib/usage";
import { citedIds, wordCount, type Essay } from "./check";
import { clean, type ScoredItem, type WeightedInterest } from "./clean";
import { dispatchDue, type DispatchResult, type DispatchStore } from "./dispatch";
import { gather, windowFor, type GatherReport } from "./gather";
import { assignIds, writeEssay } from "./write";

type Admin = SupabaseClient<Database>;
type DigestRow = Database["public"]["Tables"]["digests"]["Row"];

export const X_DIGEST_CREDIT_CAP = config.x.dailyPostCap * PRICING.perPost;

// --- Dispatch --------------------------------------------------------------

export function supabaseDispatchStore(admin: Admin): DispatchStore {
  return {
    async dueProfiles(now) {
      const { data, error } = await admin
        .from("profiles")
        .select("id, timezone, digest_time, next_run_at")
        .not("onboarded_at", "is", null)
        .lte("next_run_at", now.toISOString());
      if (error) throw new Error(`Couldn't read due profiles (${error.code}).`);
      return data.map((p) => ({ id: p.id, timezone: p.timezone, digestTime: p.digest_time, nextRunAt: p.next_run_at! }));
    },
    async insertDigest(userId, digestDate) {
      const { data, error } = await admin
        .from("digests")
        .upsert(
          { user_id: userId, digest_date: digestDate, kind: "scheduled", status: "pending" },
          { onConflict: "user_id,digest_date", ignoreDuplicates: true },
        )
        .select("id");
      if (error) throw new Error(`Couldn't queue a digest (${error.code}).`);
      return data.length > 0;
    },
    async advance(userId, expected, next) {
      const { data, error } = await admin
        .from("profiles")
        .update({ next_run_at: next })
        .eq("id", userId)
        .eq("next_run_at", expected)
        .select("id");
      if (error) throw new Error(`Couldn't move the next run (${error.code}).`);
      return data.length > 0;
    },
  };
}

/** Takes one pending job, atomically (for update skip locked), after requeueing stale ones. */
export async function claimDigest(admin: Admin, digestId?: string): Promise<DigestRow | null> {
  const { data, error } = await admin.rpc("claim_digest", {
    p_stale_after_minutes: config.digest.staleAfterMinutes,
    p_max_attempts: config.digest.maxAttempts,
    ...(digestId ? { p_digest_id: digestId } : {}),
  });
  if (error) throw new Error(`Couldn't claim a digest (${error.code}).`);
  return data?.[0] ?? null;
}

// --- One digest ------------------------------------------------------------

export type ProcessOutcome = {
  id: string;
  userId: string;
  date: string;
  status: "ready" | "quiet" | "pending" | "failed";
  error?: string;
  durationMs: number;
  gather?: GatherReport;
  items?: number;
  geminiRequests?: number;
  model?: string;
};

/** A snapshot of a cited item, kept with the digest (raw posts aren't stored). */
function snapshot(item: SourceItem) {
  if (item.kind === "news") {
    return { kind: "news", url: item.url, text: item.text, outlet: item.outlet, publishedAt: item.publishedAt };
  }
  return {
    kind: "post",
    url: item.url,
    text: item.text,
    author: { handle: item.author.handle, name: item.author.name },
    publishedAt: item.publishedAt,
    quoted: item.quoted,
    links: item.links,
  };
}

export type DigestContent = Essay & {
  notices: string[];
  meta: {
    model: string | null;
    words: number;
    items: number;
    posts: number;
    news: number;
    xCredits: number;
    geminiRequests: number;
    durationMs: number;
    /** Time per stage, to keep runs inside maxDuration. */
    stagesMs: { read: number; gather: number; write: number };
    sample: boolean;
  };
};

class Permanent extends Error {}

/** What an unfinished run gathered, kept in digests.gathered for a retry. */
type Gathered = { windowStart: string; windowEnd: string; items: ScoredItem[]; report: GatherReport };

function parseGathered(value: unknown): Gathered | null {
  const v = value as Partial<Gathered> | null;
  if (!v || typeof v.windowStart !== "string" || typeof v.windowEnd !== "string" || !Array.isArray(v.items) || !v.report) return null;
  return v as Gathered;
}

/** What a failure means, in a sentence fit to show. Raw errors stay in the logs. */
export function plainError(err: unknown): string {
  if (err instanceof Permanent) return err.message;
  if (err instanceof ApiError && (err.status === 503 || err.status === 500)) return "Gemini was overloaded and couldn't write the essay.";
  if (err instanceof ApiError && err.status === 429) return "Gemini's rate limit was reached while writing.";
  if (err instanceof GeminiOutOfTime) return "Gemini took too long to write the essay.";
  if (err instanceof Error && err.message.length <= 200 && !err.message.startsWith("{")) return err.message;
  return "Something went wrong while writing the digest.";
}

export async function processDigest(
  admin: Admin,
  job: DigestRow,
  opts: { live?: boolean; deadline?: number } = {},
): Promise<ProcessOutcome> {
  const started = Date.now();
  const deadline = opts.deadline ?? started + config.digest.tickDeadlineMs;
  const base = { id: job.id, userId: job.user_id, date: job.digest_date };
  let report: GatherReport | undefined;

  // Only the run holding the lock may finish the job.
  const finish = async (patch: Database["public"]["Tables"]["digests"]["Update"]) => {
    const { error } = await admin
      .from("digests")
      // Working data goes as soon as the job ends; a retry (pending) keeps it.
      .update({ ...patch, locked_at: null, ...(patch.status === "pending" ? {} : { gathered: null }) })
      .eq("id", job.id)
      .eq("status", "running")
      .eq("locked_at", job.locked_at!);
    if (error) throw new Error(`Couldn't save the digest (${error.code}).`);
  };

  try {
    const [profileRes, interestsRes, accountsRes, lastGoodRes] = await Promise.all([
      admin.from("profiles").select("timezone").eq("id", job.user_id).single(),
      admin.from("interests").select("label, search_query, weight").eq("user_id", job.user_id).eq("active", true),
      admin.from("followed_accounts").select("handle").eq("user_id", job.user_id),
      admin
        .from("digests")
        .select("window_end")
        .eq("user_id", job.user_id)
        .in("status", ["ready", "quiet"])
        .lt("digest_date", job.digest_date)
        .order("digest_date", { ascending: false })
        .limit(1)
        .maybeSingle(),
    ]);
    if (profileRes.error || interestsRes.error || accountsRes.error || lastGoodRes.error) {
      throw new Error("Couldn't read the profile, interests or accounts.");
    }
    const timeZone = profileRes.data.timezone;
    const interests: WeightedInterest[] = interestsRes.data.map((i) => ({ label: i.label, searchQuery: i.search_query, weight: i.weight }));
    const handles = accountsRes.data.map((a) => a.handle);
    const now = new Date();
    const usageDate = localDate(timeZone, now);

    const meterFor = (provider: "twitterapi" | "gemini_writer" | "gemini_light", cap: number) =>
      dbMeter({ admin, userId: job.user_id, usageDate, provider, purpose: "digest", cap });

    const stages = { read: Date.now() - started, gather: 0, write: 0 };
    const gatherStart = Date.now();
    // A retry reuses what an earlier attempt gathered (and paid for).
    const saved = parseGathered(job.gathered);
    let window: { start: Date; end: Date };
    let cleaned: { items: ScoredItem[] };
    if (saved) {
      window = { start: new Date(saved.windowStart), end: new Date(saved.windowEnd) };
      cleaned = { items: saved.items };
      report = saved.report;
    } else {
      window = windowFor(lastGoodRes.data?.window_end ? new Date(lastGoodRes.data.window_end) : null, now);
      const xCreditsLeft = await remainingUnits({
        admin,
        userId: job.user_id,
        usageDate,
        provider: "twitterapi",
        purpose: "digest",
        cap: X_DIGEST_CREDIT_CAP,
      });
      const x = createXProvider({ meter: meterFor("twitterapi", X_DIGEST_CREDIT_CAP), live: opts.live });
      const gathered = await gather({ x, handles, interests, window, xCreditsLeft });
      report = gathered.report;
      cleaned = clean(gathered.items, { interests, window });
      const keep: Gathered = {
        windowStart: window.start.toISOString(),
        windowEnd: window.end.toISOString(),
        items: cleaned.items,
        report,
      };
      const { error: keepError } = await admin
        .from("digests")
        .update({ gathered: keep as unknown as Json })
        .eq("id", job.id)
        .eq("locked_at", job.locked_at!);
      if (keepError) console.warn("Couldn't keep the gathered items for a retry:", keepError.code);
    }
    stages.gather = Date.now() - gatherStart;

    const meta = (extra: Partial<DigestContent["meta"]>): DigestContent["meta"] => ({
      model: null,
      words: 0,
      items: cleaned.items.length,
      posts: report!.posts,
      news: report!.news,
      xCredits: report!.xCredits,
      geminiRequests: 0,
      durationMs: Date.now() - started,
      stagesMs: stages,
      sample: report!.sample,
      ...extra,
    });

    // Too little to say: no model call, no padding.
    if (cleaned.items.length < config.digest.minUsefulItems) {
      const content: DigestContent = {
        title: "A quiet day",
        summary: "There was little to report from your accounts and topics in this window.",
        sections: [],
        alsoNoted: [],
        notices: report.notices,
        meta: meta({}),
      };
      await finish({
        status: "quiet",
        content: content as unknown as Json,
        sources: {},
        window_start: window.start.toISOString(),
        window_end: window.end.toISOString(),
        error: null,
        finished_at: new Date().toISOString(),
      });
      return { ...base, status: "quiet", durationMs: Date.now() - started, gather: report, items: cleaned.items.length };
    }

    const caps = config.gemini.dailyRequestCaps;
    const meters: Record<ModelRole, ReturnType<typeof meterFor>> = {
      writer: meterFor("gemini_writer", caps.writer),
      light: meterFor("gemini_light", caps.light),
    };
    let written;
    const writeStart = Date.now();
    try {
      written = await writeEssay({ date: job.digest_date, timeZone, interests, items: cleaned.items, notes: report.writerNotes, meters, deadline });
    } catch (err) {
      if (err instanceof GeminiCapReached) throw new Permanent("Today's writing limit was reached. The next digest will be written as usual.");
      throw err;
    }
    stages.write = Date.now() - writeStart;
    if (!written.essay.sections.length) throw new Error("The essay came back with no paragraphs that cite a source.");

    const ids = assignIds(cleaned.items);
    const sources: Record<string, ReturnType<typeof snapshot>> = {};
    for (const id of citedIds(written.essay)) sources[id] = snapshot(ids.get(id)!);

    const content: DigestContent = {
      ...written.essay,
      notices: report.notices,
      meta: meta({ model: written.model, words: wordCount(written.essay), geminiRequests: written.requests }),
    };
    await finish({
      status: "ready",
      content: content as unknown as Json,
      sources: sources as unknown as Json,
      window_start: window.start.toISOString(),
      window_end: window.end.toISOString(),
      error: null,
      finished_at: new Date().toISOString(),
    });
    return {
      ...base,
      status: "ready",
      durationMs: Date.now() - started,
      gather: report,
      items: cleaned.items.length,
      geminiRequests: written.requests,
      model: written.model,
    };
  } catch (err) {
    const message = plainError(err);
    console.error(`Digest ${job.id} failed (attempt ${job.attempts}):`, err instanceof Error ? err.message.slice(0, 300) : err);
    const giveUp = err instanceof Permanent || job.attempts >= config.digest.maxAttempts;
    await finish(
      giveUp
        ? { status: "failed", error: message, finished_at: new Date().toISOString() }
        : { status: "pending", error: message },
    ).catch((e) => console.error("Couldn't record the failure:", e instanceof Error ? e.message : e));
    return { ...base, status: giveUp ? "failed" : "pending", error: message, durationMs: Date.now() - started, gather: report };
  }
}

// --- The whole tick --------------------------------------------------------

export type TickResult = { dispatch: DispatchResult; processed: ProcessOutcome[] };

/**
 * One cron tick: dispatch, then claim and process jobs until none are left
 * or the claim budget is spent, so the last job still fits in maxDuration.
 */
export async function runTick(opts: { live?: boolean; now?: Date } = {}): Promise<TickResult> {
  const started = Date.now();
  const admin = createAdminClient();
  const dispatch = await dispatchDue(supabaseDispatchStore(admin), opts.now ?? new Date());
  const processed: ProcessOutcome[] = [];
  while (Date.now() - started < config.digest.claimBudgetMs) {
    const job = await claimDigest(admin);
    if (!job) break;
    const outcome = await processDigest(admin, job, { ...opts, deadline: started + config.digest.tickDeadlineMs });
    processed.push(outcome);
    // A job put back for retry waits for the next tick instead of retrying at once.
    if (outcome.status === "pending") break;
  }
  return { dispatch, processed };
}

// --- Queue today's digest now ------------------------------------------------

export type QueueResult = { ok: true; digestId: string } | { ok: false; reason: string };

/**
 * Queues today's digest for one person, as a manual run. A failed day can be
 * retried; a day that already has a digest (or one on the way) can't.
 * Phase 5's "Write it now" uses this too.
 */
export async function queueToday(admin: Admin, userId: string, now = new Date()): Promise<QueueResult> {
  const { data: profile, error } = await admin.from("profiles").select("timezone").eq("id", userId).single();
  if (error) return { ok: false, reason: "Couldn't read the profile." };
  const date = localDate(profile.timezone, now);
  const { data: existing } = await admin
    .from("digests")
    .select("id, status")
    .eq("user_id", userId)
    .eq("digest_date", date)
    .maybeSingle();
  if (existing) {
    if (existing.status === "ready" || existing.status === "quiet") return { ok: false, reason: "Today's digest is already written." };
    if (existing.status !== "failed") return { ok: true, digestId: existing.id };
    const { error: retryError } = await admin
      .from("digests")
      .update({ status: "pending", kind: "manual", attempts: 0, error: null, finished_at: null, locked_at: null })
      .eq("id", existing.id)
      .eq("status", "failed");
    return retryError ? { ok: false, reason: "Couldn't queue it." } : { ok: true, digestId: existing.id };
  }
  const { data, error: insertError } = await admin
    .from("digests")
    .insert({ user_id: userId, digest_date: date, kind: "manual", status: "pending" })
    .select("id")
    .single();
  if (insertError?.code === "23505") return queueToday(admin, userId, now); // raced with dispatch
  return insertError ? { ok: false, reason: "Couldn't queue it." } : { ok: true, digestId: data.id };
}
