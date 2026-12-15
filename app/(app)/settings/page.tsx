import { Suspense } from "react";
import { signOut } from "@/app/(auth)/login/actions";
import { NotBuilt } from "@/components/not-built";
import { createClient } from "@/lib/supabase/server";

export const metadata = { title: "Settings" };

export default function SettingsPage() {
  return (
    <>
      <NotBuilt title="Settings" phase={5} />
      <section aria-labelledby="account" className="mt-10 border-t border-rule pt-6">
        <h2 id="account" className="text-sm font-medium text-muted">
          Account
        </h2>
        <Suspense fallback={<p className="mt-2 min-h-6 text-muted">Loading…</p>}>
          <SignedInAs />
        </Suspense>
        <form action={signOut} className="mt-4">
          <button
            type="submit"
            className="inline-flex min-h-11 items-center rounded-md border border-muted px-4 text-sm font-medium"
          >
            Sign out
          </button>
        </form>
      </section>
    </>
  );
}

async function SignedInAs() {
  const supabase = await createClient();
  const { data } = await supabase.auth.getClaims();
  const email = typeof data?.claims?.email === "string" ? data.claims.email : null;
  return <p className="mt-2">{email ? `Signed in as ${email}` : "Not signed in."}</p>;
}
