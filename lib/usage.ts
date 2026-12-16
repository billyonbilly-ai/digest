import "@/lib/server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/lib/supabase/database.types";

export type Provider = Database["public"]["Tables"]["api_usage"]["Row"]["provider"];
export type Purpose = "digest" | "onboarding";

/**
 * Gate for metered calls. Reserve the worst-case cost before a call; if it
 * returns false the cap is reached and the call must not be made. Settle
 * after the call, even when it failed, with what it actually cost.
 */
export interface Meter {
  reserve(units: number): Promise<boolean>;
  settle(reserved: number, actual: number): Promise<void>;
}

/** Records to api_usage and enforces the cap in Postgres (atomic). */
export function dbMeter(opts: {
  admin: SupabaseClient<Database>;
  userId: string;
  usageDate: string;
  provider: Provider;
  purpose: Purpose;
  cap: number;
}): Meter {
  const key = {
    p_user_id: opts.userId,
    p_usage_date: opts.usageDate,
    p_provider: opts.provider,
    p_purpose: opts.purpose,
  };
  return {
    async reserve(units) {
      const { data, error } = await opts.admin.rpc("reserve_usage", { ...key, p_units: units, p_cap: opts.cap });
      if (error) throw new Error(`Couldn't check the usage cap (${error.code}).`);
      return data === true;
    },
    async settle(reserved, actual) {
      const { error } = await opts.admin.rpc("settle_usage", { ...key, p_reserved: reserved, p_actual: actual });
      if (error) throw new Error(`Couldn't record usage (${error.code}).`);
    },
  };
}

/** In-memory meter for fixtures and tests. Same rules, nothing persisted. */
export function memoryMeter(cap: number): Meter & { used: () => number; calls: () => number } {
  let used = 0;
  let calls = 0;
  return {
    async reserve(units) {
      if (used + units > cap) return false;
      used += units;
      return true;
    },
    async settle(reserved, actual) {
      used = Math.max(0, used - reserved + actual);
      calls += 1;
    },
    used: () => used,
    calls: () => calls,
  };
}

/** How many units are left today for a provider and purpose. */
export async function remainingUnits(opts: {
  admin: SupabaseClient<Database>;
  userId: string;
  usageDate: string;
  provider: Provider;
  purpose: Purpose;
  cap: number;
}): Promise<number> {
  const { data, error } = await opts.admin
    .from("api_usage")
    .select("units")
    .eq("user_id", opts.userId)
    .eq("usage_date", opts.usageDate)
    .eq("provider", opts.provider)
    .eq("purpose", opts.purpose)
    .maybeSingle();
  if (error) throw new Error(`Couldn't read usage (${error.code}).`);
  return Math.max(0, opts.cap - (data?.units ?? 0));
}
