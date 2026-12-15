// Everything that isn't a secret. Secrets live in lib/env.ts.
export const config = {
  models: { writer: "gemini-3.8-flash", light: "gemini-3.5-flash-lite" },
  // Hard daily request caps, under the free tier's per-project limits
  // (about 20 a day on Flash, 500 on Flash-Lite).
  gemini: { dailyRequestCaps: { writer: 15, light: 100 } },
  x: {
    requestIntervalMs: 5200, // free accounts: 1 request per 5s; lower after first payment
    dailyPostCap: 200, // hard limit for digests, about $0.90 a month (15 credits a post)
    onboardingCreditCap: 3000, // hard daily limit for setup lookups, $0.03
    maxAccounts: 30,
    timeSlices: 4, // the day is searched in slices so the cap doesn't favour the evening
    recentPostsForInterests: 40,
    // Development reads sample data unless this is "live". Production is always live.
    devSource: "fixtures" as "fixtures" | "live",
  },
  news: { perInterest: 8, locale: { hl: "en-NG", gl: "NG", ceid: "NG:en" } },
  digest: { defaultTime: "20:00", defaultTimezone: "Africa/Lagos", maxItems: 120 },
} as const;

export type Config = typeof config;
