// Drives the real sign-in page in Chrome at phone width (390px) against a
// running app, using throwaway accounts that are deleted at the end.
//
// Usage: npm run dev, then npm run auth:check [-- --url=http://localhost:3000]
// Screenshots go to the folder given by --shots (default: .auth-check/).
import { mkdirSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { chromium, type Browser, type Page } from "playwright-core";
import { publicEnv } from "@/lib/public-env";
import { createAdminClient } from "@/lib/supabase/admin";
import { arg } from "./lib/cli";

const BASE = arg("url") ?? "http://localhost:3000";
const SHOTS = arg("shots") ?? ".auth-check";
const admin = createAdminClient();
const results: { check: string; ok: boolean; detail?: string }[] = [];
const record = (check: string, ok: boolean, detail?: string) => results.push({ check, ok, detail });
const notes: string[] = [];
const phone = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true };

async function signIn(page: Page, email: string, password: string) {
  await page.goto(`${BASE}/login`, { waitUntil: "networkidle" });
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
}

async function alertText(page: Page) {
  const alert = page.getByRole("alert").filter({ hasText: /\S/ });
  await alert.waitFor({ timeout: 10_000 });
  return (await alert.textContent())?.trim() ?? "";
}

async function main() {
  mkdirSync(SHOTS, { recursive: true });
  const created: string[] = [];
  const email = `auth-check-${randomBytes(4).toString("hex")}@example.com`;
  const password = randomBytes(18).toString("base64url");
  let browser: Browser | undefined;

  try {
    const { data, error } = await admin.auth.admin.createUser({ email, password, email_confirm: true });
    if (error || !data.user) throw new Error(`Couldn't create the test user (${error?.code}).`);
    created.push(data.user.id);

    browser = await chromium.launch({ channel: "chrome", headless: true });
    const context = await browser.newContext(phone);
    const page = await context.newPage();

    // Signed out: any app page sends you to /login.
    await page.goto(`${BASE}/settings`, { waitUntil: "networkidle" });
    record("Signed out, /settings redirects to /login", new URL(page.url()).pathname === "/login");
    await page.screenshot({ path: `${SHOTS}/1-sign-in.png`, fullPage: true });

    // Password-manager hints and the show-password toggle.
    const emailAc = await page.getByLabel("Email").getAttribute("autocomplete");
    const pwAc = await page.getByLabel("Password", { exact: true }).getAttribute("autocomplete");
    record("Autocomplete hints: username + current-password", emailAc === "username" && pwAc === "current-password");
    await page.getByLabel("Password", { exact: true }).fill("visible?");
    await page.getByRole("button", { name: "Show" }).click();
    const shownType = await page.getByLabel("Password", { exact: true }).getAttribute("type");
    record("Show password reveals it", shownType === "text");
    await page.getByRole("button", { name: "Hide" }).click();

    // Wrong password: plain error, email kept.
    await signIn(page, email, "definitely-wrong-password");
    const wrong = await alertText(page);
    record("Wrong password shows a plain error", /don't match/.test(wrong), wrong);
    record("Email is kept after an error", (await page.getByLabel("Email").inputValue()) === email);
    await page.screenshot({ path: `${SHOTS}/2-wrong-password.png`, fullPage: true });

    // Right password: lands on Today, signed in.
    await signIn(page, email, password);
    // A new account goes on to onboarding (Today redirects there).
    await page.waitForURL(`${BASE}/onboarding`, { timeout: 15_000 });
    record("Sign in lands on onboarding for a new account", new URL(page.url()).pathname === "/onboarding");

    // Session cookie survives closing the app (persistent, not session-only).
    const cookies = await context.cookies();
    const auth = cookies.filter((c) => c.name.startsWith("sb-") && c.name.includes("auth-token"));
    const days = auth.length ? (Math.min(...auth.map((c) => c.expires)) - Date.now() / 1000) / 86400 : 0;
    record("Session cookie is persistent (300+ days)", days > 300, `${Math.round(days)} days`);

    // "Close the app": a brand-new browser with only the saved cookies.
    const state = await context.storageState();
    await context.close();
    const reopened = await browser.newContext({ ...phone, storageState: state });
    const page2 = await reopened.newPage();
    await page2.goto(`${BASE}/settings`, { waitUntil: "networkidle" });
    const signedInAs = page2.getByText(`Signed in as ${email}`);
    await signedInAs.waitFor({ timeout: 15_000 }).catch(() => undefined);
    record("Still signed in after reopening", await signedInAs.isVisible());
    await page2.screenshot({ path: `${SHOTS}/3-settings-signed-in.png`, fullPage: true });

    // Signed in: /login sends you back to the app.
    await page2.goto(`${BASE}/login`, { waitUntil: "networkidle" });
    record("Signed in, /login redirects into the app", ["/", "/onboarding"].includes(new URL(page2.url()).pathname));

    // Sign out.
    await page2.goto(`${BASE}/settings`, { waitUntil: "networkidle" });
    await page2.getByRole("button", { name: "Sign out" }).click();
    await page2.waitForURL(`${BASE}/login`, { timeout: 15_000 });
    await page2.goto(`${BASE}/settings`, { waitUntil: "networkidle" });
    record("Sign out works and stays signed out", new URL(page2.url()).pathname === "/login");

    // Sign-up form. With sign-ups closed, submitting must say so plainly.
    // With them open, submitting is skipped: Supabase rejects test domains,
    // and a real domain could email a stranger while "Confirm email" is on.
    await page2.goto(`${BASE}/login`, { waitUntil: "networkidle" });
    await page2.getByRole("button", { name: "Create an account" }).click();
    const newPwAc = await page2.getByLabel("Password", { exact: true }).getAttribute("autocomplete");
    record("Sign-up asks for a new-password", newPwAc === "new-password");
    await page2.getByLabel("Email").fill(`auth-check-new-${randomBytes(4).toString("hex")}@example.com`);
    await page2.getByLabel("Password", { exact: true }).fill(randomBytes(12).toString("base64url"));
    await page2.screenshot({ path: `${SHOTS}/4-sign-up.png`, fullPage: true });
    const settings = await authSettings();
    if (settings.disable_signup) {
      await page2.getByRole("button", { name: "Create account" }).click();
      const closed = await alertText(page2).catch(() => "no message");
      record("Sign-ups closed: plain message", /Sign-ups are closed/.test(closed), closed);
    } else {
      notes.push("Sign-ups are open, so the closed-sign-ups message wasn't tested. Rerun after turning them off.");
    }
    if (!settings.mailer_autoconfirm) {
      notes.push('"Confirm email" is still on in Supabase. Turn it off before creating your account (SETUP.md).');
    }
  } finally {
    await browser?.close();
    for (const id of created) {
      const { error } = await admin.auth.admin.deleteUser(id);
      record(`Test user deleted`, !error, error?.code);
    }
  }

  for (const r of results) {
    console.log(`${r.ok ? "PASS" : "FAIL"}  ${r.check}${r.detail ? ` (${r.detail})` : ""}`);
  }
  for (const note of notes) console.log(`NOTE  ${note}`);
  const failed = results.filter((r) => !r.ok).length;
  console.log(`\n${results.length - failed} passed, ${failed} failed. Screenshots in ${SHOTS}/`);
  if (failed) process.exit(1);
}

// Public, read-only auth settings for the project.
async function authSettings(): Promise<{ disable_signup?: boolean; mailer_autoconfirm?: boolean }> {
  const { supabaseUrl, supabasePublishableKey } = publicEnv();
  const res = await fetch(`${supabaseUrl}/auth/v1/settings`, { headers: { apikey: supabasePublishableKey } });
  if (!res.ok) throw new Error(`Couldn't read auth settings (HTTP ${res.status}).`);
  return res.json();
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : "Something went wrong.");
  process.exit(1);
});
