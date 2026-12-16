// Proves row level security on the hosted database.
//
// Creates two throwaway users, A and B, gives A one row in every table,
// then checks that B (and a signed-out visitor) can't read or change A's
// rows, and that A can only make the writes the app allows. Both users and
// all their rows are deleted at the end, even when a check fails.
//
// Usage: npm run rls:check
import { randomBytes } from "node:crypto";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { createAdminClient } from "@/lib/supabase/admin";
import type { Database } from "@/lib/supabase/database.types";
import { publicEnv } from "@/lib/public-env";

type Client = SupabaseClient<Database>;
type Result = { check: string; ok: boolean; detail?: string };

const results: Result[] = [];
const record = (check: string, ok: boolean, detail?: string) => results.push({ check, ok, detail });

// Postgres error codes, so a refusal for the wrong reason doesn't pass.
const DENIED = "42501"; // insufficient_privilege, also raised by RLS checks
const CHECK_FAILED = "23514"; // check_violation
const BAD_PARAMETER = "22023"; // invalid_parameter_value
const refusedWith = (error: { code?: string; message?: string } | null, code: string) =>
  [error?.code === code, error ? `${error.code}: ${error.message}` : "no error"] as const;

const admin = createAdminClient();
const { supabaseUrl, supabasePublishableKey } = publicEnv();
const newClient = (): Client =>
  createClient<Database>(supabaseUrl, supabasePublishableKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

async function createTempUser(tag: string) {
  const email = `rls-check-${tag}-${randomBytes(4).toString("hex")}@example.com`;
  const password = randomBytes(18).toString("base64url");
  const { data, error } = await admin.auth.admin.createUser({ email, password, email_confirm: true });
  if (error || !data.user) throw new Error(`Couldn't create test user ${tag} (${error?.code ?? "no user"}).`);
  const client = newClient();
  const signIn = await client.auth.signInWithPassword({ email, password });
  if (signIn.error) throw new Error(`Couldn't sign in test user ${tag} (${signIn.error.code}).`);
  return { id: data.user.id, client };
}

async function main() {
  const created: string[] = [];
  try {
    const a = await createTempUser("a");
    created.push(a.id);
    const b = await createTempUser("b");
    created.push(b.id);

    // The sign-up trigger made both profiles.
    const profiles = await admin.from("profiles").select("id").in("id", created);
    record("New users get a profile automatically", profiles.data?.length === 2);

    // Seed one row per table for A, as the server would.
    const interest = await admin
      .from("interests")
      .insert({ user_id: a.id, label: "Afrobeats", search_query: "afrobeats", origin: "manual" })
      .select("id")
      .single();
    const account = await admin
      .from("followed_accounts")
      .insert({ user_id: a.id, handle: "example_handle" })
      .select("id")
      .single();
    const digest = await admin
      .from("digests")
      .insert({ user_id: a.id, digest_date: "2026-12-15", status: "ready" })
      .select("id")
      .single();
    const usage = await admin
      .from("api_usage")
      .insert({ user_id: a.id, usage_date: "2026-12-15", provider: "twitterapi", purpose: "digest", units: 15, calls: 1 });
    if (interest.error || account.error || digest.error || usage.error) {
      throw new Error("Couldn't seed rows for user A.");
    }
    const digestId = digest.data.id;

    // --- B can't see A's rows -------------------------------------------
    const bProfiles = await b.client.from("profiles").select("*").eq("id", a.id);
    record("B reads A's profiles: sees nothing", bProfiles.data?.length === 0, bProfiles.error?.message);
    for (const table of ["interests", "followed_accounts", "digests", "api_usage"] as const) {
      // digests.gathered is hidden from users, so name readable columns there.
      const { data, error } = await b.client.from(table).select(table === "digests" ? "id, content" : "*").eq("user_id", a.id);
      record(`B reads A's ${table}: sees nothing`, data?.length === 0, error?.message);
    }

    // --- B can't change A's rows ------------------------------------------
    const bProfile = await b.client.from("profiles").update({ x_handle: "hijack" }).eq("id", a.id).select();
    record("B edits A's profile: no rows changed", (bProfile.data ?? []).length === 0);

    const bInterest = await b.client
      .from("interests")
      .insert({ user_id: a.id, label: "Planted", search_query: "planted", origin: "manual" });
    record("B adds an interest for A: refused", ...refusedWith(bInterest.error, DENIED));

    const bDeleteAccount = await b.client.from("followed_accounts").delete().eq("user_id", a.id).select();
    record("B deletes A's accounts: no rows deleted", (bDeleteAccount.data ?? []).length === 0);

    const bRead = await b.client.from("digests").update({ read_at: new Date().toISOString() }).eq("id", digestId).select("id");
    record("B marks A's digest read: no rows changed", (bRead.data ?? []).length === 0);

    const aDigest = await a.client.from("digests").select("id, status, content, sources").eq("id", digestId);
    record("A reads own digest: allowed", aDigest.data?.length === 1, aDigest.error?.message);
    const aGathered = await a.client.from("digests").select("gathered").eq("id", digestId);
    record("A reads own digest's gathered data: refused (server-only)", ...refusedWith(aGathered.error, DENIED));

    // --- A's own writes: only what the app allows -------------------------
    const aOwn = await a.client.from("interests").select("id");
    record("A reads own interests: sees 1", aOwn.data?.length === 1);

    const aHandle = await a.client.from("profiles").update({ x_handle: "someone" }).eq("id", a.id).select();
    record("A edits own handle: allowed", aHandle.data?.length === 1, aHandle.error?.message);

    const aSchedule = await a.client
      .from("profiles")
      .update({ next_run_at: new Date().toISOString() })
      .eq("id", a.id);
    record("A sets own next_run_at: refused (server-only)", ...refusedWith(aSchedule.error, DENIED));

    const aMarkRead = await a.client
      .from("digests")
      .update({ read_at: new Date().toISOString() })
      .eq("id", digestId)
      .select("id");
    record("A marks own digest read: allowed", aMarkRead.data?.length === 1, aMarkRead.error?.message);

    const aStatus = await a.client.from("digests").update({ status: "failed" }).eq("id", digestId);
    record("A changes own digest status: refused", ...refusedWith(aStatus.error, DENIED));

    const aNewDigest = await a.client.from("digests").insert({ user_id: a.id, digest_date: "2026-12-16" });
    record("A inserts a digest: refused", ...refusedWith(aNewDigest.error, DENIED));

    const aUsage = await a.client
      .from("api_usage")
      .insert({ user_id: a.id, usage_date: "2026-12-16", provider: "twitterapi", purpose: "digest", units: 1 });
    record("A writes usage: refused", ...refusedWith(aUsage.error, DENIED));

    // --- Usage caps hold under concurrency --------------------------------
    const usageKey = { p_user_id: b.id, p_usage_date: "2026-12-15", p_provider: "twitterapi", p_purpose: "digest" };
    const attempts = await Promise.all(
      Array.from({ length: 12 }, () => admin.rpc("reserve_usage", { ...usageKey, p_units: 300, p_cap: 3000 })),
    );
    const granted = attempts.filter((r) => r.data === true).length;
    record("12 parallel 300-credit reservations, cap 3000: exactly 10 granted", granted === 10, `${granted} granted`);
    await admin.rpc("settle_usage", { ...usageKey, p_reserved: 300, p_actual: 45 });
    const afterSettle = await admin.from("api_usage").select("units, calls").match({ user_id: b.id, usage_date: "2026-12-15" }).single();
    record(
      "Settling a 300 reservation at 45 frees the difference",
      afterSettle.data?.units === 2745 && afterSettle.data?.calls === 1,
      JSON.stringify(afterSettle.data),
    );
    const userReserve = await b.client.rpc("reserve_usage", { ...usageKey, p_units: 0, p_cap: 1_000_000 });
    record("A signed-in user can't call reserve_usage", ...refusedWith(userReserve.error, DENIED));
    const userSettle = await b.client.rpc("settle_usage", { ...usageKey, p_reserved: 3000, p_actual: 0 });
    record("A signed-in user can't call settle_usage", ...refusedWith(userSettle.error, DENIED));

    // --- Signed-out visitors see nothing ----------------------------------
    const anon = newClient();
    const anonDigests = await anon.from("digests").select("id");
    record("Signed-out visitor reads digests: sees nothing", (anonDigests.data ?? []).length === 0);

    // --- The 30-account limit holds even for the server -------------------
    const handles = Array.from({ length: 30 }, (_, i) => ({ user_id: b.id, handle: `limit_${i}` }));
    const fill = await admin.from("followed_accounts").insert(handles);
    const over = await admin.from("followed_accounts").insert({ user_id: b.id, handle: "one_too_many" });
    record("31st followed account: refused", !fill.error && over.error?.code === CHECK_FAILED, fill.error?.message ?? over.error?.message);

    // --- Bad time zones are rejected --------------------------------------
    const badTz = await a.client.from("profiles").update({ timezone: "Mars/Olympus" }).eq("id", a.id);
    record("Unknown time zone: refused", ...refusedWith(badTz.error, BAD_PARAMETER));
  } finally {
    for (const id of created) {
      const { error } = await admin.auth.admin.deleteUser(id);
      if (error) console.error(`Couldn't delete test user ${id}: ${error.code ?? error.name}`);
    }
    if (created.length) {
      const left = await admin.from("profiles").select("id").in("id", created);
      const leftDigests = await admin.from("digests").select("id").in("user_id", created);
      record(
        "Test users deleted, with all their rows",
        left.data?.length === 0 && leftDigests.data?.length === 0,
      );
    }
  }

  for (const r of results) {
    console.log(`${r.ok ? "PASS" : "FAIL"}  ${r.check}${!r.ok && r.detail ? ` (${r.detail})` : ""}`);
  }
  const failed = results.filter((r) => !r.ok).length;
  console.log(`\n${results.length - failed} passed, ${failed} failed.`);
  if (failed) process.exit(1);
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : "Something went wrong.");
  process.exit(1);
});
