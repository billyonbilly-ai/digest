import "@/lib/server-only";
import { config } from "@/lib/config";
import { serverEnv } from "@/lib/env";
import type { Meter } from "@/lib/usage";
import { FixturesProvider } from "./fixtures";
import { TwitterApiProvider } from "./twitterapi";
import type { XProvider } from "./types";

export type XSourceMode = "live" | "fixtures";

/**
 * Production always reads live X data and never falls back to samples.
 * Development uses samples unless config.x.devSource is "live" or a script
 * passes --live.
 */
export function xSourceMode(opts: { live?: boolean } = {}): XSourceMode {
  if (process.env.NODE_ENV === "production") return "live";
  if (opts.live) return "live";
  return config.x.devSource;
}

export function createXProvider(opts: { meter: Meter; live?: boolean }): XProvider {
  if (xSourceMode(opts) === "fixtures") return new FixturesProvider();
  return new TwitterApiProvider({ apiKey: serverEnv().TWITTERAPI_IO_KEY, meter: opts.meter });
}
