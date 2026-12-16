import { redirect } from "next/navigation";
import { Suspense } from "react";
import { requireUser } from "@/lib/auth/user";
import { config } from "@/lib/config";
import { forBrowser, parseXContext } from "@/lib/interests/onboard";
import { OnboardingFlow, type OnboardingState } from "./onboarding-flow";

export const metadata = { title: "Set up" };
// Reading an X profile and asking the model takes up to a minute or so.
export const maxDuration = 120;

export default function OnboardingPage() {
  return (
    <main className="mx-auto max-w-md px-5 pb-16 pt-8">
      <p className="font-serif text-2xl font-semibold tracking-tight">Digest</p>
      <div className="mt-8">
        <Suspense fallback={<p className="text-muted">Loading…</p>}>
          <Onboarding />
        </Suspense>
      </div>
    </main>
  );
}

async function Onboarding() {
  const { supabase, userId } = await requireUser();
  const [profile, interests, followed] = await Promise.all([
    supabase
      .from("profiles")
      .select("x_handle, timezone, digest_time, onboarding_step, onboarded_at, x_context")
      .eq("id", userId)
      .single(),
    supabase
      .from("interests")
      .select("id, label, weight, active, origin")
      .order("weight", { ascending: false })
      .order("created_at", { ascending: true }),
    supabase.from("followed_accounts").select("handle, display_name").order("created_at", { ascending: true }),
  ]);
  if (!profile.data) throw new Error("Couldn't load your profile.");
  if (profile.data.onboarded_at) redirect("/");

  const p = profile.data;
  const context = parseXContext(p.x_context);
  const initial: OnboardingState = {
    step: p.onboarding_step as OnboardingState["step"],
    handle: p.x_handle,
    // A reading for a different handle is stale; step 2 reads again.
    // A failed one is kept: step 2 offers to read again.
    context: context && context.handle === p.x_handle ? forBrowser(context) : null,
    interests: interests.data ?? [],
    followed: (followed.data ?? []).map((f) => ({ handle: f.handle, name: f.display_name })),
    time: p.digest_time.slice(0, 5),
    timeZone: p.timezone,
    maxAccounts: config.x.maxAccounts,
  };
  return <OnboardingFlow initial={initial} />;
}
