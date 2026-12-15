// Everything that isn't a secret. Secrets live in lib/env.ts.
export const config = {
  models: { writer: "gemini-3.8-flash", light: "gemini-3.5-flash-lite" },
  x: {
    requestIntervalMs: 5200, // free accounts: 1 request per 5s; lower after first payment
    dailyPostCap: 200, // hard limit, about $0.90 a month
    maxAccounts: 30,
  },
  news: { perInterest: 8, locale: { hl: "en-NG", gl: "NG", ceid: "NG:en" } },
  digest: { defaultTime: "20:00", defaultTimezone: "Africa/Lagos", maxItems: 120 },
} as const;

export type Config = typeof config;
