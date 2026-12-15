// Exercises every source once and prints normalized items.
//
//   npm run sources:test -- --handle=<handle>            sample data, free
//   npm run sources:test -- --handle=<handle> --live     real twitterapi.io calls
//
// Live runs bill your account's usage (the only account, or --email=...),
// save each raw response to fixtures/live/ (git-ignored) and compare the
// credits our meter recorded with the change in the twitterapi.io balance.
// Optional: --news="search query" (default: "Lagos").
import { mkdirSync, writeFileSync } from "node:fs";
import { config } from "@/lib/config";
import { serverEnv } from "@/lib/env";
import { localDate } from "@/lib/schedule";
import { FixturesProvider } from "@/lib/sources/fixtures";
import { fetchNews } from "@/lib/sources/news";
import { TwitterApiProvider, PRICING } from "@/lib/sources/twitterapi";
import { parseHandle, type PostItem, type SourceItem, type XProvider } from "@/lib/sources/types";
import { createAdminClient } from "@/lib/supabase/admin";
import { dbMeter } from "@/lib/usage";
import { arg } from "./lib/cli";

const ago = (iso: string) => {
  const mins = Math.round((Date.now() - new Date(iso).getTime()) / 60_000);
  return mins < 60 ? `${mins}m ago` : `${Math.round(mins / 60)}h ago`;
};
const clip = (s: string, n = 110) => (s.length > n ? `${s.slice(0, n - 1)}…` : s).replace(/\s+/g, " ");

function printItem(item: SourceItem) {
  if (item.kind === "post") {
    const e = item.engagement;
    console.log(`  [${item.id}] @${item.author.handle} · ${ago(item.publishedAt)} · likes ${e.likes}, reposts ${e.reposts}, replies ${e.replies}`);
    console.log(`      ${clip(item.text)}`);
    if (item.quoted) console.log(`      quoting @${item.quoted.handle}: ${clip(item.quoted.text, 80)}`);
    if (item.links.length) console.log(`      links: ${item.links.join(", ")}`);
  } else {
    console.log(`  [${item.id}] ${item.outlet ?? "unknown outlet"} · ${ago(item.publishedAt)}`);
    console.log(`      ${clip(item.text)}`);
  }
}

async function accountToBill(admin: ReturnType<typeof createAdminClient>) {
  const email = arg("email")?.toLowerCase();
  const { data, error } = await admin.auth.admin.listUsers({ perPage: 200 });
  if (error) throw new Error(`Couldn't list accounts (${error.code}).`);
  const users = email ? data.users.filter((u) => u.email?.toLowerCase() === email) : data.users;
  if (users.length !== 1) {
    throw new Error(email ? `No account for ${email}.` : "More than one account exists. Pass --email=<the account to bill>.");
  }
  const { data: profile } = await admin.from("profiles").select("timezone").eq("id", users[0]!.id).single();
  return { userId: users[0]!.id, timezone: profile?.timezone ?? config.digest.defaultTimezone };
}

async function main() {
  const handle = parseHandle(arg("handle") ?? "");
  if (!handle) throw new Error("Pass an X handle: npm run sources:test -- --handle=<handle> [--live]");
  const live = arg("live") === "true";
  const started = Date.now();
  let balanceOf: (() => Promise<number>) | null = null;
  let onboarding: XProvider;
  let digest: XProvider;
  let reports: TwitterApiProvider[] = [];

  if (live) {
    const env = serverEnv();
    if (!env.TWITTERAPI_IO_KEY) throw new Error("TWITTERAPI_IO_KEY is empty in .env.local.");
    const admin = createAdminClient();
    const { userId, timezone } = await accountToBill(admin);
    const usageDate = localDate(timezone);
    const dir = `fixtures/live/${new Date().toISOString().replace(/[:.]/g, "-")}`;
    mkdirSync(dir, { recursive: true });
    let n = 0;
    const save = (endpoint: string, body: unknown) => {
      n += 1;
      writeFileSync(`${dir}/${String(n).padStart(2, "0")}${endpoint.replace(/\//g, "_")}.json`, JSON.stringify(body, null, 2));
    };
    const make = (purpose: "onboarding" | "digest", cap: number) =>
      new TwitterApiProvider({
        apiKey: env.TWITTERAPI_IO_KEY,
        meter: dbMeter({ admin, userId, usageDate, provider: "twitterapi", purpose, cap }),
        onResponse: save,
      });
    const o = make("onboarding", config.x.onboardingCreditCap);
    const d = make("digest", config.x.dailyPostCap * PRICING.perPost);
    onboarding = o;
    digest = d;
    reports = [o, d];
    balanceOf = () => o.balance();
    console.log(`Live. Billing usage for ${usageDate} (${timezone}). Raw responses: ${dir}/\n`);
  } else {
    onboarding = digest = new FixturesProvider();
    console.log("Sample data (no network, no credits). Add --live for real calls.\n");
  }

  const before = balanceOf ? await balanceOf() : null;
  const beforeAgain = balanceOf ? await balanceOf() : null;

  const profile = await onboarding.getProfile(handle);
  console.log("Profile");
  if (!profile) console.log("  Not found.");
  else
    console.log(
      `  @${profile.displayHandle} (${profile.name}) · ${profile.status} · ${profile.followers} followers · ${profile.following} following · ${profile.postsCount} posts\n  ${clip(profile.bio)}`,
    );

  let following: Awaited<ReturnType<XProvider["getFollowing"]>> = [];
  let recent: PostItem[] = [];
  let posts: PostItem[] = [];
  if (profile && profile.status === "active") {
    following = await onboarding.getFollowing(handle);
    console.log(`\nFollowing: ${following.length} accounts (one page)`);
    for (const f of following.slice(0, 5)) console.log(`  @${f.displayHandle} · ${f.name} · ${clip(f.bio, 70)}`);
    if (following.length > 5) console.log(`  …and ${following.length - 5} more`);

    recent = await onboarding.getRecentPosts(handle, 20);
    console.log(`\nRecent posts: ${recent.length}`);
    recent.slice(0, 5).forEach(printItem);

    const until = new Date();
    const since = new Date(until.getTime() - 24 * 3600_000);
    const searched = [handle, ...following.slice(0, 4).map((f) => f.handle)];
    posts = await digest.getPostsFrom(searched, since, until, 80);
    console.log(
      `\nPosts in the last 24 hours from ${searched.map((h) => `@${h}`).join(", ")} (batched search, ${config.x.timeSlices} time slices, max 80): ${posts.length}`,
    );
    posts.slice(0, 8).forEach(printItem);
  }

  const query = arg("news") ?? "Lagos";
  const until = new Date();
  const news = await fetchNews([{ label: query, searchQuery: query }], {
    since: new Date(until.getTime() - 24 * 3600_000),
    until,
  });
  console.log(`\nNews for "${query}": ${news.items.length} headlines${news.failures.length ? `, failed: ${news.failures[0]!.message}` : ""}`);
  news.items.slice(0, 5).forEach(printItem);

  console.log("\nCredits");
  if (before !== null && beforeAgain !== null && balanceOf) {
    const after = await balanceOf();
    const recorded = reports.reduce((s, r) => s + r.report.creditsRecorded, 0);
    const calls = reports.reduce((s, r) => s + r.report.calls, 0);
    const spent = beforeAgain - after;
    console.log(`  Balance check itself costs: ${before - beforeAgain} credits`);
    console.log(`  Spent (balance before - after): ${spent} credits = $${(spent / 100_000).toFixed(5)}`);
    console.log(`  Recorded by our meter: ${recorded} credits over ${calls} calls`);
    console.log(spent === recorded ? "  Match." : `  Difference: ${recorded - spent} (our meter ${recorded > spent ? "over" : "under"}-counts)`);
    const failures = reports.flatMap((r) => r.report.failures);
    if (failures.length) console.log(`  Failed calls: ${failures.join("; ")}`);
  } else {
    console.log("  None (sample data).");
  }
  console.log(`\nTook ${((Date.now() - started) / 1000).toFixed(1)}s.`);
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : "Something went wrong.");
  process.exit(1);
});
