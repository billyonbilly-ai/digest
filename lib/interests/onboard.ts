import "server-only";
import { z } from "zod";
import { config } from "@/lib/config";
import { GeminiCapReached, generateStructured } from "@/lib/gemini";
import { localDate } from "@/lib/schedule";
import { createXProvider } from "@/lib/sources";
import { CapReached } from "@/lib/sources/twitterapi";
import { XUnavailableError, type PostItem, type XProfile } from "@/lib/sources/types";
import { createAdminClient } from "@/lib/supabase/admin";
import { dbMeter } from "@/lib/usage";
import { PRICING } from "@/lib/sources/twitterapi";
import {
  buildInferencePrompt,
  cleanInference,
  INFERENCE_SYSTEM,
  inferenceSchema,
  isThin,
  type InferredInterest,
} from "./infer";
import { STARTER_INTERESTS } from "./starter";

export const suggestionSchema = z.object({
  handle: z.string(),
  name: z.string(),
  bio: z.string(),
  avatarUrl: z.string().nullable(),
  followers: z.number(),
  interests: z.array(z.string()),
});
export type Suggestion = z.infer<typeof suggestionSchema>;

export const xContextSchema = z.object({
  handle: z.string().nullable(),
  status: z.enum(["read", "skipped", "missing", "protected", "unavailable", "thin", "error"]),
  /** One plain sentence for the person, when something went wrong or was thin. */
  note: z.string().nullable(),
  readAt: z.string(),
  suggestions: z.array(suggestionSchema),
  /**
   * What was read from X when the model then failed, kept so "Try again"
   * asks the model only and doesn't pay for X twice. Cleared on success.
   */
  pending: z
    .object({
      profile: z.custom<XProfile>((v) => typeof v === "object" && v !== null),
      following: z.array(z.custom<XProfile>((v) => typeof v === "object" && v !== null)),
      recent: z.array(z.custom<PostItem>((v) => typeof v === "object" && v !== null)),
    })
    .nullable()
    .optional(),
});
export type XContext = z.infer<typeof xContextSchema>;

/** The context without the kept X reading, which never goes to the browser. */
export function forBrowser(context: XContext): XContext {
  return { ...context, pending: null };
}

export function parseXContext(value: unknown): XContext | null {
  const parsed = xContextSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

const NOTES = {
  missing: (h: string) => `There's no X account called @${h}. Here's a starter set of topics instead; pick what fits.`,
  protected: (h: string) => `@${h} is private, so its posts and follows can't be read. Here's a starter set instead.`,
  unavailable: (h: string) => `@${h} is suspended or unavailable on X. Here's a starter set instead.`,
  thin: (h: string) => `@${h} has very little public activity to learn from, so these are mostly starter topics.`,
  xDown: "X couldn't be reached just now, so these are starter topics. You can add accounts in the next step.",
  modelDown: "Topics couldn't be worked out automatically just now, so these are starter topics. Trying again won't use X credits.",
  partial: (h: string) => `Today's X limit was reached part way through reading @${h}, so these are based on part of it.`,
};

/**
 * Reads the public X profile and infers interests, once per handle. Replaces
 * earlier inferred interests (keeping any the person added), and stores
 * account suggestions for the next step.
 */
export async function readProfileAndInfer(
  userId: string,
  handle: string | null,
  timezone: string,
  /** A kept reading from a failed attempt: skips X entirely. */
  reuse: XContext["pending"] = null,
): Promise<XContext> {
  const admin = createAdminClient();
  const usageDate = localDate(timezone);
  const xMeter = dbMeter({
    admin,
    userId,
    usageDate,
    provider: "twitterapi",
    purpose: "onboarding",
    cap: config.x.onboardingCreditCap,
  });
  const lightMeter = dbMeter({
    admin,
    userId,
    usageDate,
    provider: "gemini_light",
    purpose: "onboarding",
    cap: config.gemini.dailyRequestCaps.light,
  });

  let status: XContext["status"] = handle ? "read" : "skipped";
  let note: string | null = null;
  let interests: InferredInterest[] = [];
  let following: XProfile[] = [];
  let pending: XContext["pending"] = null;

  if (handle) {
    try {
      const x = createXProvider({ meter: xMeter });
      const profile = reuse ? reuse.profile : await x.getProfile(handle);
      if (!profile) {
        status = "missing";
        note = NOTES.missing(handle);
      } else if (profile.status !== "active") {
        status = profile.status;
        note = NOTES[profile.status](handle);
      } else {
        // Hitting the cap part way keeps what was already read (and paid for).
        let partial = false;
        const orPartial = async <T,>(read: () => Promise<T>, empty: T): Promise<T> => {
          try {
            return await read();
          } catch (err) {
            if (!(err instanceof CapReached)) throw err;
            partial = true;
            return empty;
          }
        };
        following = reuse ? reuse.following : await orPartial(() => x.getFollowing(handle), [] as XProfile[]);
        const recent = reuse
          ? reuse.recent
          : await orPartial(() => x.getRecentPosts(handle, config.x.recentPostsForInterests), [] as PostItem[]);
        if (partial) note = NOTES.partial(handle);
        if (isThin(profile, following, recent)) {
          status = "thin";
          note = partial ? NOTES.partial(handle) : NOTES.thin(handle);
        }
        try {
          const result = await generateStructured({
            role: "light",
            system: INFERENCE_SYSTEM,
            prompt: buildInferencePrompt({ profile, following, recent }),
            schema: inferenceSchema,
            meters: { light: lightMeter },
            temperature: 0.4,
          });
          interests = cleanInference(result.data, following.map((f) => f.handle));
        } catch (err) {
          console.error("Interest inference failed", err instanceof Error ? err.message : err);
          note = NOTES.modelDown;
          if (!(err instanceof GeminiCapReached)) status = "error";
          pending = { profile, following, recent };
        }
      }
    } catch (err) {
      if (!(err instanceof XUnavailableError || err instanceof CapReached)) throw err;
      console.error("X read failed during onboarding", err.message);
      status = "error";
      note = NOTES.xDown;
    }
  }

  if (interests.length === 0) {
    interests = STARTER_INTERESTS.map((s) => ({ ...s, accounts: [] }));
  }

  // Suggestions: followed accounts the model tied to at least one interest.
  const byHandle = new Map(following.map((f) => [f.handle, f]));
  const tied = new Map<string, Set<string>>();
  for (const i of interests) for (const h of i.accounts) tied.set(h, (tied.get(h) ?? new Set()).add(i.label));
  const suggestions: Suggestion[] = [...tied.entries()]
    .map(([h, labels]) => ({ f: byHandle.get(h), labels }))
    .filter((s): s is { f: XProfile; labels: Set<string> } => Boolean(s.f) && s.f!.status === "active")
    .map(({ f, labels }) => ({
      handle: f.handle,
      name: f.name,
      bio: f.bio.slice(0, 160),
      avatarUrl: f.avatarUrl,
      followers: f.followers,
      interests: [...labels],
    }));

  // Replace previously inferred interests; keep the ones the person added.
  const del = await admin.from("interests").delete().eq("user_id", userId).eq("origin", "inferred");
  if (del.error) throw new Error(`Couldn't clear old interests (${del.error.code}).`);
  const { data: manual } = await admin.from("interests").select("label").eq("user_id", userId);
  const taken = new Set((manual ?? []).map((m) => m.label.toLowerCase()));
  const rows = interests
    .filter((i) => !taken.has(i.label.toLowerCase()))
    .map((i) => ({
      user_id: userId,
      label: i.label,
      search_query: i.searchQuery,
      weight: i.weight,
      origin: "inferred" as const,
      // Pre-select the clearly central ones; the rest wait for a tap.
      active: i.weight >= 4,
    }));
  if (rows.length) {
    const ins = await admin.from("interests").insert(rows);
    if (ins.error) throw new Error(`Couldn't save interests (${ins.error.code}).`);
  }

  const context: XContext = { handle, status, note, readAt: new Date().toISOString(), suggestions, pending };
  const upd = await admin.from("profiles").update({ x_context: context }).eq("id", userId);
  if (upd.error) throw new Error(`Couldn't save the profile reading (${upd.error.code}).`);
  return context;
}

/** Checks a handle is a real, public account before it's added. 18 credits. */
export async function lookUpAccount(
  userId: string,
  handle: string,
  timezone: string,
): Promise<{ ok: true; profile: XProfile } | { ok: false; error: string }> {
  const admin = createAdminClient();
  const meter = dbMeter({
    admin,
    userId,
    usageDate: localDate(timezone),
    provider: "twitterapi",
    purpose: "onboarding",
    cap: config.x.onboardingCreditCap,
  });
  try {
    const profile = await createXProvider({ meter }).getProfile(handle);
    if (!profile) return { ok: false, error: `There's no X account called @${handle}. Check the spelling.` };
    if (profile.status === "protected") return { ok: false, error: `@${handle} is private, so its posts can't be read.` };
    if (profile.status === "unavailable") return { ok: false, error: `@${handle} is suspended or unavailable on X.` };
    return { ok: true, profile };
  } catch (err) {
    if (err instanceof CapReached) {
      return { ok: false, error: `Today's limit for checking accounts is used up (${PRICING.perProfile} credits each). Try again tomorrow.` };
    }
    if (err instanceof XUnavailableError) return { ok: false, error: "X couldn't be reached just now. Try again in a minute." };
    throw err;
  }
}
