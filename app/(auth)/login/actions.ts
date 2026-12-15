"use server";

import { redirect } from "next/navigation";
import { authErrorMessage } from "@/lib/auth/messages";
import { createClient } from "@/lib/supabase/server";

export type AuthState = { error?: string; email?: string };

const MIN_PASSWORD = 8;

export async function authenticate(_prev: AuthState, formData: FormData): Promise<AuthState> {
  const mode = formData.get("mode") === "sign-up" ? "sign-up" : "sign-in";
  const email = String(formData.get("email") ?? "").trim();
  const password = String(formData.get("password") ?? "");

  if (!email || !password) {
    return { email, error: "Enter your email and password." };
  }
  if (mode === "sign-up" && password.length < MIN_PASSWORD) {
    return { email, error: `Use a password of at least ${MIN_PASSWORD} characters.` };
  }

  const supabase = await createClient();

  if (mode === "sign-in") {
    const { error } = await supabase.auth.signInWithPassword({ email, password });
    if (error) return { email, error: describe(error) };
  } else {
    const { data, error } = await supabase.auth.signUp({ email, password });
    if (error) return { email, error: describe(error) };
    if (!data.session) {
      // Supabase still has "Confirm email" on, so no session was created.
      return { email, error: authErrorMessage("email_not_confirmed") };
    }
  }

  redirect("/");
}

export async function signOut() {
  const supabase = await createClient();
  await supabase.auth.signOut();
  redirect("/login");
}

function describe(error: { code?: string; status?: number; name: string }) {
  if (!error.code) {
    // Log the shape only; never the email or password.
    console.error("Auth error without code", { name: error.name, status: error.status });
  }
  return authErrorMessage(error.code);
}
