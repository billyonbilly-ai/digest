// Gathers the window's posts and headlines. X problems never fail the run:
// the digest is then written from news alone and says so.
import "@/lib/server-only";
import { config } from "@/lib/config";
import { fetchNews } from "@/lib/sources/news";
import { FixturesProvider } from "@/lib/sources/fixtures";
import { PRICING, TwitterApiProvider } from "@/lib/sources/twitterapi";
import { XUnavailableError, type PostItem, type SourceItem, type XProvider } from "@/lib/sources/types";
import type { WeightedInterest } from "./clean";

/**
 * From the end of the last successful digest to now: 24 hours for a first
 * digest, never more than 48 (so a failed day is caught up, but not a week).
 */
export function windowFor(lastGoodEnd: Date | null, now: Date): { start: Date; end: Date } {
  const hour = 3600_000;
  const floor = now.getTime() - config.digest.maxWindowHours * hour;
  const start = lastGoodEnd ? lastGoodEnd.getTime() : now.getTime() - config.digest.windowHours * hour;
  return { start: new Date(Math.min(Math.max(start, floor), now.getTime() - hour)), end: now };
}

export type GatherReport = {
  posts: number;
  news: number;
  xCredits: number;
  xCalls: number;
  newsFailures: number;
  /** Plain sentences for the reader about what's missing, shown with the digest. */
  notices: string[];
  /** Sentences for the writer about what's missing. */
  writerNotes: string[];
  sample: boolean;
};

export async function gather(opts: {
  x: XProvider;
  handles: string[];
  interests: WeightedInterest[];
  window: { start: Date; end: Date };
  /** Credits left under today's cap. */
  xCreditsLeft: number;
}): Promise<{ items: SourceItem[]; report: GatherReport }> {
  const notices: string[] = [];
  const writerNotes: string[] = [];
  let posts: PostItem[] = [];

  const maxPosts = Math.min(config.x.dailyPostCap, Math.floor(opts.xCreditsLeft / PRICING.perPost));
  if (opts.handles.length && maxPosts < 1) {
    notices.push("Today's X limit was already used, so this digest is from news only.");
    writerNotes.push("No posts from X today; write from the headlines only.");
  } else if (opts.handles.length) {
    try {
      posts = await opts.x.getPostsFrom(opts.handles, opts.window.start, opts.window.end, maxPosts);
      if (opts.x instanceof TwitterApiProvider && opts.x.report.truncated) {
        notices.push("Today's X limit was reached, so some posts weren't read.");
      }
    } catch (err) {
      const why = err instanceof XUnavailableError ? err.message : "X couldn't be reached.";
      console.warn("X failed during gather:", err instanceof Error ? err.message : err);
      notices.push(`Posts from X are missing today (${why.replace(/\.$/, "")}), so this digest is from news only.`);
      writerNotes.push("No posts from X today; write from the headlines only.");
    }
  }

  const news = opts.interests.length
    ? await fetchNews(opts.interests.map((i) => ({ label: i.label, searchQuery: i.searchQuery })), {
        since: opts.window.start,
        until: opts.window.end,
      })
    : { items: [], failures: [] };
  if (opts.interests.length && news.failures.length === opts.interests.length) {
    notices.push("News headlines couldn't be fetched today.");
  }

  const report = opts.x instanceof TwitterApiProvider ? opts.x.report : null;
  return {
    items: [...posts, ...news.items],
    report: {
      posts: posts.length,
      news: news.items.length,
      xCredits: report?.creditsRecorded ?? 0,
      xCalls: report?.calls ?? 0,
      newsFailures: news.failures.length,
      notices,
      writerNotes,
      sample: opts.x instanceof FixturesProvider,
    },
  };
}
