import "server-only";
import { createServerClient } from "@supabase/ssr";
import { io } from "next/cache";
import { cookies } from "next/headers";
import { publicEnv } from "@/lib/public-env";
import type { Database } from "./database.types";

// One client per request; never share it across requests.
export async function createClient() {
  const cookieStore = await cookies();
  // Supabase checks token expiry against the clock. Tell Next.js this is
  // request-time work, so it is never prerendered into a shell.
  await io();
  const { supabaseUrl, supabasePublishableKey } = publicEnv();
  return createServerClient<Database>(supabaseUrl, supabasePublishableKey, {
    cookies: {
      getAll() {
        return cookieStore.getAll();
      },
      setAll(cookiesToSet) {
        try {
          for (const { name, value, options } of cookiesToSet) {
            cookieStore.set(name, value, options);
          }
        } catch {
          // Called from a Server Component, which can't set cookies.
          // proxy.ts refreshes the session on every request instead.
        }
      },
    },
  });
}
