// Walks through onboarding in Chrome at phone width (390px) against a
// running app, with a throwaway account that is deleted at the end.
// Run it with the app in fixtures mode (config.x.devSource) so X costs
// nothing; the interest step makes one real light-model Gemini call.
//
// Usage: npm run dev, then npm run onboarding:check [-- --url=... --shots=...]
import { mkdirSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { chromium, type Browser, type Page } from "playwright-core";
import { createAdminClient } from "@/lib/supabase/admin";
import { xSourceMode } from "@/lib/sources";
import { arg } from "./lib/cli";

const BASE = arg("url") ?? "http://localhost:3000";
const SHOTS = arg("shots") ?? ".auth-check/onboarding";
const admin = createAdminClient();
const results: { check: string; ok: boolean; detail?: string }[] = [];
const record = (check: string, ok: boolean, detail?: string) => results.push({ check, ok, detail });
const phone = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true };

const shot = (page: Page, name: string) => page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true });
const heading = (page: Page, name: string) => page.getByRole("heading", { level: 1, name }).waitFor({ timeout: 90_000 });

async function main() {
  if (xSourceMode() !== "fixtures") throw new Error("Set config.x.devSource to \"fixtures\" first: this check must not spend X credits.");
  mkdirSync(SHOTS, { recursive: true });
  const email = `onboarding-check-${randomBytes(4).toString("hex")}@example.com`;
  const password = randomBytes(18).toString("base64url");
  let userId: string | undefined;
  let browser: Browser | undefined;

  try {
    const { data, error } = await admin.auth.admin.createUser({ email, password, email_confirm: true });
    if (error || !data.user) throw new Error(`Couldn't create the test user (${error?.code}).`);
    userId = data.user.id;

    browser = await chromium.launch({ channel: "chrome", headless: true });
    const context = await browser.newContext({ ...phone, timezoneId: "Europe/London" });
    const page = await context.newPage();

    await page.goto(`${BASE}/login`, { waitUntil: "networkidle" });
    await page.getByLabel("Email").fill(email);
    await page.getByLabel("Password", { exact: true }).fill(password);
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await page.waitForURL(`${BASE}/onboarding`, { timeout: 15_000 });
    record("New account lands on onboarding", true);

    // Step 1: handle.
    await heading(page, "What’s your X handle?");
    await page.getByLabel("X handle", { exact: true }).fill("not a handle!");
    await page.getByRole("button", { name: "Continue" }).click();
    const bad = await page.getByRole("alert").filter({ hasText: /handle/ }).textContent({ timeout: 10_000 });
    record("Invalid handle gets a plain error", /doesn't look like an X handle/.test(bad ?? ""), bad ?? "");
    await page.getByLabel("X handle", { exact: true }).fill("https://x.com/sample_reader");
    await shot(page, "1-handle");
    await page.getByRole("button", { name: "Continue" }).click();

    // Step 2: interests (reads the sample profile, asks the light model).
    await heading(page, "Your interests");
    await shot(page, "2a-reading");
    const group = page.getByRole("group", { name: "Topics" });
    await group.waitFor({ timeout: 90_000 });
    await page.waitForTimeout(1200); // let the bubbles settle
    const bubbles = group.getByRole("button");
    const count = await bubbles.count();
    record("12 to 18 interest bubbles", count >= 12 && count <= 18, `${count}`);
    await shot(page, "2b-interests");
    // Select every bubble that isn't selected yet among the first five.
    for (let i = 0; i < 5; i++) {
      const b = bubbles.nth(i);
      if ((await b.getAttribute("aria-pressed")) === "false") await b.click();
    }
    await page.getByLabel("Add your own").fill("Lagos rail");
    await page.getByRole("button", { name: "Add", exact: true }).click();
    await group.getByRole("button", { name: "Lagos rail" }).waitFor();
    record("Own interest added and selected", (await group.getByRole("button", { name: "Lagos rail" }).getAttribute("aria-pressed")) === "true");
    await page.waitForTimeout(1200);
    await shot(page, "2c-interests-chosen");

    // Reload: progress is saved and X isn't read again.
    await page.reload({ waitUntil: "networkidle" });
    await group.waitFor({ timeout: 15_000 });
    record("Reload keeps step 2 and its bubbles", (await group.getByRole("button").count()) === count + 1);
    await page.getByRole("button", { name: "Continue" }).click();

    // Step 3: accounts.
    await heading(page, "Accounts to follow");
    const boxes = page.getByRole("checkbox");
    await boxes.first().waitFor({ timeout: 10_000 }).catch(() => undefined);
    const suggested = await boxes.count();
    record("Accounts suggested from the following list", suggested > 0, `${suggested}`);
    for (let i = 0; i < Math.min(3, suggested); i++) await boxes.nth(i).check();
    // Add a sample account that isn't already listed.
    const candidates = ["ChessNaija", "LagosFoodMap", "DesignLagos", "TandaPayHQ", "SolarCoopNG"];
    let extra = "";
    for (const c of candidates) {
      if ((await page.getByRole("checkbox", { name: new RegExp(`@${c}`, "i") }).count()) === 0) { extra = c; break; }
    }
    await page.getByLabel("Add any account").fill(`@${extra}`);
    await page.getByRole("button", { name: "Add", exact: true }).click();
    await page.getByRole("checkbox", { name: new RegExp(`@${extra}`, "i") }).waitFor({ timeout: 15_000 });
    const counter = await page.getByText(/of 30 accounts/).textContent();
    record("Count shows accounts out of 30", /4\s*of 30/.test(counter ?? ""), counter ?? "");
    const firstRow = await page.getByRole("checkbox").first().getAttribute("id");
    record("Hand-added account is listed first", firstRow === `acct-${extra.toLowerCase()}`, firstRow ?? "");
    await shot(page, "3-accounts");
    await page.getByRole("button", { name: "Continue" }).click();

    // Step 4: time.
    await heading(page, "When should it arrive?");
    record("Default time is 8:00 PM", (await page.getByLabel("Digest time").inputValue()) === "20:00");
    const zone = await page.getByLabel("Time zone").inputValue();
    record("Time zone detected from the device", zone === "Europe/London", zone);
    await shot(page, "4-time");
    await page.getByRole("button", { name: "Write my first digest now" }).click();
    await page.waitForURL(`${BASE}/`, { timeout: 15_000 });
    await page.getByText("Your first digest is queued").waitFor({ timeout: 15_000 });
    await shot(page, "5-today");

    // What got saved.
    const { data: profile } = await admin.from("profiles").select("*").eq("id", userId).single();
    record("Profile finished", !!profile?.onboarded_at && profile.x_handle === "sample_reader" && profile.timezone === "Europe/London");
    record("Next run is set in the future", !!profile?.next_run_at && new Date(profile.next_run_at) > new Date(), profile?.next_run_at ?? "");
    const { data: digests } = await admin.from("digests").select("kind, status").eq("user_id", userId);
    record("Today's digest queued", digests?.length === 1 && digests[0]?.status === "pending", JSON.stringify(digests));
    const { count: follows } = await admin.from("followed_accounts").select("id", { count: "exact", head: true }).eq("user_id", userId);
    record("Followed accounts saved", follows === 4, `${follows}`);

    // Finished: /onboarding goes back to Today.
    await page.goto(`${BASE}/onboarding`, { waitUntil: "networkidle" });
    record("Onboarded user is sent from /onboarding to Today", new URL(page.url()).pathname === "/");
  } catch (err) {
    record("Walkthrough completed", false, err instanceof Error ? err.message.split("\n")[0] : "unknown error");
  } finally {
    await browser?.close();
    if (userId) {
      const { error } = await admin.auth.admin.deleteUser(userId);
      record("Test user deleted", !error, error?.code);
    }
  }

  for (const r of results) console.log(`${r.ok ? "PASS" : "FAIL"}  ${r.check}${r.detail ? ` (${r.detail})` : ""}`);
  const failed = results.filter((r) => !r.ok).length;
  console.log(`\n${results.length - failed} passed, ${failed} failed. Screenshots in ${SHOTS}/`);
  if (failed) process.exit(1);
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : "Something went wrong.");
  process.exit(1);
});
