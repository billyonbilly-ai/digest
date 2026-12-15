// Public values, safe in the browser. Each variable is referenced literally
// so Next.js can inline it into the client bundle.
function required(name: string, value: string | undefined): string {
  if (!value) throw new Error(`Missing ${name}. See .env.example.`);
  return value;
}

export function publicEnv() {
  return {
    supabaseUrl: required("NEXT_PUBLIC_SUPABASE_URL", process.env.NEXT_PUBLIC_SUPABASE_URL),
    supabasePublishableKey: required(
      "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY",
      process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
    ),
  };
}
