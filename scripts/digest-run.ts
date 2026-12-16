// Runs the digest pipeline locally (pg_cron can't reach localhost).
//
//   npm run digest:run -- --demo            throwaway user, sample X posts, real
//                                           headlines; prints the essay, then deletes
//                                           the user (add --keep to keep it)
//   npm run digest:run -- --email=<email>   today's digest for that account, now
//                                           (sample X posts unless --live)
//   npm run digest:run -- --handle=<x handle>  the same, finding the account by X handle
//   npm run digest:run -- --live            one cron tick, exactly as production
//
// Gemini calls are real in every mode and count against the daily caps.
import { randomBytes } from "node:crypto";
import { sampleAccounts } from "@/fixtures/x-sample";
import { config } from "@/lib/config";
import { claimDigest, processDigest, queueToday, runTick, type DigestContent, type ProcessOutcome } from "@/lib/digest/run";
import { xSourceMode } from "@/lib/sources";
import { createAdminClient } from "@/lib/supabase/admin";
import { arg } from "./lib/cli";

const admin = createAdminClient();
const live = arg("live") === "true";

const DEMO_INTERESTS = [
  { label: "Lagos transport", search_query: "Lagos BRT OR Lagos rail", weight: 5 },
  { label: "Nigerian fintech", search_query: "Nigeria fintech", weight: 4 },
  { label: "Afrobeats", search_query: "Afrobeats", weight: 4 },
  { label: "Nigerian football", search_query: "Super Eagles OR NPFL", weight: 3 },
  { label: "AI policy", search_query: "AI regulation Africa", weight: 3 },
  { label: "West Africa climate", search_query: "West Africa flooding OR heatwave", weight: 2 },
];

async function printDigest(outcome: ProcessOutcome) {
  const { data } = await admin.from("digests").select("status, content, sources, window_start, window_end, error").eq("id", outcome.id).single();
  const line = "─".repeat(64);
  console.log(`\n${line}\nDigest ${outcome.date} · ${outcome.status}${outcome.error ? ` · ${outcome.error}` : ""}`);
  if (data?.window_start) console.log(`Window: ${data.window_start} → ${data.window_end}`);
  const c = data?.content as DigestContent | null;
  if (c) {
    console.log(`${line}\n\n# ${c.title}\n\n${c.summary}\n`);
    for (const n of c.notices) console.log(`(Notice: ${n})\n`);
    for (const s of c.sections) {
      console.log(`## ${s.heading}\n`);
      for (const p of s.paragraphs) console.log(`${p.text} [${p.sourceIds.join(", ")}]\n`);
    }
    if (c.alsoNoted.length) {
      console.log("## Also noted\n");
      for (const a of c.alsoNoted) console.log(`- ${a.text} [${a.sourceIds.join(", ")}]`);
      console.log("");
    }
    const sources = (data?.sources ?? {}) as Record<string, { kind: string; text: string; url: string; outlet?: string; author?: { handle: string } }>;
    if (Object.keys(sources).length) {
      console.log(`${line}\nSources`);
      for (const [id, s] of Object.entries(sources)) {
        const by = s.kind === "post" ? `@${s.author?.handle}` : (s.outlet ?? "news");
        console.log(`  ${id.padEnd(4)} ${by}: ${s.text.replace(/\s+/g, " ").slice(0, 90)}`);
      }
    }
    const m = c.meta;
    console.log(
      `${line}\n${m.words} words · ${m.items} items used (${m.posts} posts, ${m.news} headlines gathered) · ` +
        `X: ${m.xCredits} credits${m.sample ? " (sample data)" : ""} · Gemini: ${m.geminiRequests} request(s), ${m.model ?? "no model"} · ` +
        `${(m.durationMs / 1000).toFixed(1)}s (read ${m.stagesMs.read}ms, gather ${m.stagesMs.gather}ms, write ${m.stagesMs.write}ms)`,
    );
  }
}

async function runOne(userId: string) {
  const queued = await queueToday(admin, userId);
  if (!queued.ok) throw new Error(queued.reason);
  const job = await claimDigest(admin, queued.digestId);
  if (!job) throw new Error("The digest is already being written by another run.");
  const outcome = await processDigest(admin, job, { live });
  await printDigest(outcome);
  return outcome;
}

async function demo() {
  if (live) throw new Error("--demo always uses sample X posts; drop --live.");
  const email = `digest-demo-${randomBytes(4).toString("hex")}@example.com`;
  const { data, error } = await admin.auth.admin.createUser({ email, password: randomBytes(18).toString("base64url"), email_confirm: true });
  if (error || !data.user) throw new Error(`Couldn't create the demo user (${error?.code}).`);
  const userId = data.user.id;
  try {
    const steps = await Promise.all([
      admin.from("profiles").update({ onboarded_at: new Date().toISOString(), x_handle: "sample_reader" }).eq("id", userId),
      admin.from("interests").insert(DEMO_INTERESTS.map((i) => ({ ...i, user_id: userId, origin: "manual", active: true }))),
      admin
        .from("followed_accounts")
        .insert(sampleAccounts.map((a) => ({ user_id: userId, handle: a.userName.toLowerCase(), display_name: a.name }))),
    ]);
    const failed = steps.find((s) => s.error);
    if (failed?.error) throw new Error(`Couldn't set up the demo user (${failed.error.code}: ${failed.error.message}).`);
    console.log(`Demo user with ${DEMO_INTERESTS.length} interests and ${sampleAccounts.length} sample accounts.`);
    await runOne(userId);
  } finally {
    if (arg("keep") === "true") console.log(`\nKept the demo user ${email} (${userId}).`);
    else {
      const { error: delError } = await admin.auth.admin.deleteUser(userId);
      console.log(delError ? `\nCouldn't delete the demo user ${userId} (${delError.code}).` : "\nDemo user deleted.");
    }
  }
}

async function findUser(by: { email?: string; handle?: string }): Promise<string> {
  if (by.handle) {
    const { data } = await admin.from("profiles").select("id").eq("x_handle", by.handle.replace(/^@/, "").toLowerCase()).maybeSingle();
    if (!data) throw new Error("No account with that X handle.");
    return data.id;
  }
  const { data, error } = await admin.auth.admin.listUsers({ perPage: 200 });
  if (error) throw new Error(`Couldn't list users (${error.code}).`);
  const user = data.users.find((u) => u.email?.toLowerCase() === by.email!.toLowerCase());
  if (!user) throw new Error("No account with that email.");
  return user.id;
}

async function forAccount(by: { email?: string; handle?: string }) {
  const userId = await findUser(by);
  console.log(`X source: ${xSourceMode({ live })}${live ? " (spends credits, capped)" : ""}.`);
  await runOne(userId);
}

async function main() {
  const started = Date.now();
  if (arg("demo") === "true") await demo();
  else if (arg("email") || arg("handle")) await forAccount({ email: arg("email"), handle: arg("handle") });
  else {
    if (!live) throw new Error("A plain tick processes real people's digests: pass --live, or use --demo / --email.");
    const { dispatch, processed } = await runTick({ live: true });
    console.log(`Dispatch: ${dispatch.created} queued, ${dispatch.advanced} rescheduled, ${dispatch.skipped} already had one.`);
    for (const p of processed) await printDigest(p);
    if (!processed.length) console.log("Nothing to write.");
  }
  console.log(`\nTotal ${((Date.now() - started) / 1000).toFixed(1)}s. Caps: X ${config.x.dailyPostCap} posts/day, Gemini writer ${config.gemini.dailyRequestCaps.writer}/day.`);
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : "Something went wrong.");
  process.exit(1);
});
