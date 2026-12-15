import { redirect } from "next/navigation";
import { Suspense } from "react";
import { requireUser } from "@/lib/auth/user";

export default function TodayPage() {
  return (
    <Suspense fallback={<p className="text-muted">Loading…</p>}>
      <Today />
    </Suspense>
  );
}

// Phase 5 replaces this with the essay itself.
async function Today() {
  const { supabase, userId } = await requireUser();
  const { data: profile } = await supabase.from("profiles").select("onboarded_at").eq("id", userId).single();
  if (!profile?.onboarded_at) redirect("/onboarding");
  const { data: digest } = await supabase
    .from("digests")
    .select("status")
    .order("digest_date", { ascending: false })
    .limit(1)
    .maybeSingle();

  return (
    <section className="max-w-measure">
      <h1 className="font-serif text-3xl font-semibold">Today</h1>
      <p className="mt-3 text-muted">
        {digest?.status === "pending"
          ? "Your first digest is queued. Writing it arrives in phase 4, and this page shows it in phase 5."
          : "Not built yet. This screen arrives in phase 5."}
      </p>
    </section>
  );
}
