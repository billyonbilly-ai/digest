// Proves the pipeline's database rules on the hosted database, with a
// throwaway user that is deleted at the end: dispatch run twice (also at
// once) makes one digest, a job is claimed by one caller only, crashed jobs
// come back, and three attempts is the limit. No X or Gemini calls.
//
// Usage: npm run pipeline:check [-- --url=http://localhost:3000]
import { randomBytes } from "node:crypto";
import { config } from "@/lib/config";
import { dispatchDue } from "@/lib/digest/dispatch";
import { claimDigest, queueToday, supabaseDispatchStore } from "@/lib/digest/run";
import { localDate } from "@/lib/schedule";
import { createAdminClient } from "@/lib/supabase/admin";
import { arg } from "./lib/cli";

const admin = createAdminClient();
const results: { check: string; ok: boolean; detail?: string }[] = [];
const record = (check: string, ok: boolean, detail?: string) => results.push({ check, ok, detail });

async function main() {
  const email = `pipeline-check-${randomBytes(4).toString("hex")}@example.com`;
  const { data, error } = await admin.auth.admin.createUser({ email, password: randomBytes(18).toString("base64url"), email_confirm: true });
  if (error || !data.user) throw new Error(`Couldn't create the test user (${error?.code}).`);
  const userId = data.user.id;

  try {
    const now = new Date();
    const dueAt = new Date(now.getTime() - 60_000).toISOString();
    await admin.from("profiles").update({ onboarded_at: now.toISOString(), next_run_at: dueAt }).eq("id", userId);

    // Only ever dispatch the test user, whoever else is due.
    const real = supabaseDispatchStore(admin);
    const store = { ...real, dueProfiles: async (at: Date) => (await real.dueProfiles(at)).filter((p) => p.id === userId) };

    const [a, b] = await Promise.all([dispatchDue(store, now), dispatchDue(store, now)]);
    const { data: rows } = await admin.from("digests").select("id, digest_date, kind, status").eq("user_id", userId);
    record("Dispatch twice at once: one digest", rows?.length === 1 && a.created + b.created === 1, JSON.stringify(rows));
    record("Dispatch twice at once: next run moved once", a.advanced + b.advanced === 1);
    const { data: profile } = await admin.from("profiles").select("next_run_at, timezone").eq("id", userId).single();
    record("Next run is in the future", new Date(profile!.next_run_at!) > now, profile?.next_run_at ?? "");
    record("Digest dated by the local day it was due", rows?.[0]?.digest_date === localDate(profile!.timezone, new Date(dueAt)));

    const again = await dispatchDue(store, now);
    record("Dispatch again: nothing new", again.created === 0 && again.advanced === 0, JSON.stringify(again));

    const { data: waiting } = await admin.rpc("digest_work_waiting", {});
    record("Cron pre-check sees waiting work", waiting === true);

    const digestId = rows![0]!.id;
    const claims = await Promise.all([1, 2, 3].map(() => claimDigest(admin, digestId)));
    const won = claims.filter(Boolean);
    record("Three claims at once: one wins", won.length === 1, `${won.length}`);
    record("Claimed job is running, attempt 1", won[0]?.status === "running" && won[0]?.attempts === 1);
    record("A running job isn't claimed again", (await claimDigest(admin, digestId)) === null);

    // Simulate a crash: the lock is older than the stale limit.
    const stale = new Date(Date.now() - (config.digest.staleAfterMinutes + 1) * 60_000).toISOString();
    await admin.from("digests").update({ locked_at: stale }).eq("id", digestId);
    const reclaimed = await claimDigest(admin, digestId);
    record("Crashed job is claimed again, attempt 2", reclaimed?.attempts === 2, `${reclaimed?.attempts}`);

    await admin.from("digests").update({ locked_at: stale, attempts: config.digest.maxAttempts }).eq("id", digestId);
    const none = await claimDigest(admin, digestId);
    const { data: failed } = await admin.from("digests").select("status, error").eq("id", digestId).single();
    record("After the last attempt it fails, not retries", none === null && failed?.status === "failed", failed?.error ?? "");

    const retry = await queueToday(admin, userId, new Date(dueAt));
    const { data: requeued } = await admin.from("digests").select("status, attempts, kind").eq("id", digestId).single();
    record(
      "A failed day can be queued again (Write it now)",
      retry.ok && requeued?.status === "pending" && requeued.attempts === 0 && requeued.kind === "manual",
      JSON.stringify(requeued),
    );
    await admin.from("digests").update({ status: "ready" }).eq("id", digestId);
    const refused = await queueToday(admin, userId, new Date(dueAt));
    record("A written day can't be queued again", !refused.ok, refused.ok ? "" : refused.reason);

    const url = arg("url") ?? "http://localhost:3000";
    const res = await fetch(`${url}/api/cron/dispatch`, { method: "POST", headers: { authorization: "Bearer wrong" } }).catch(() => null);
    if (res) record("Dispatch route refuses a wrong secret", res.status === 401, `${res.status}`);
    else console.log(`NOTE  ${url} isn't running, so the route wasn't checked.`);
  } finally {
    const { error: delError } = await admin.auth.admin.deleteUser(userId);
    record("Test user deleted", !delError, delError?.code);
  }

  for (const r of results) console.log(`${r.ok ? "PASS" : "FAIL"}  ${r.check}${r.detail ? ` (${r.detail})` : ""}`);
  const failedCount = results.filter((r) => !r.ok).length;
  console.log(`\n${results.length - failedCount} passed, ${failedCount} failed.`);
  if (failedCount) process.exit(1);
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : "Something went wrong.");
  process.exit(1);
});
