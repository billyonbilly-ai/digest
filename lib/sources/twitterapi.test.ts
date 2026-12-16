import { describe, expect, it } from "vitest";
import { apiTweetOf, samplePosts } from "@/fixtures/x-sample";
import { memoryMeter } from "@/lib/usage";
import { normalizeTweet, parseXDate, PRICING, TwitterApiProvider, type ApiTweet } from "./twitterapi";
import { XUnavailableError } from "./types";

const now = new Date("2026-12-15T19:00:00Z");
const tweet = (id: string) => apiTweetOf({ ...samplePosts[0]!, id, minutesAgo: 60 }, now);

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

/** A fake twitterapi.io that answers search requests from a script. */
function fakeApi(script: (url: URL, call: number) => Response | Promise<Response>) {
  const urls: URL[] = [];
  const fetchImpl = (async (input: URL | string) => {
    const url = new URL(String(input));
    urls.push(url);
    return script(url, urls.length);
  }) as typeof fetch;
  return { fetchImpl, urls };
}

const searchPage = (n: number, more: boolean, offset = 0) =>
  json(200, {
    tweets: Array.from({ length: n }, (_, i) => tweet(String(1000 + offset + i))),
    has_next_page: more,
    next_cursor: more ? `cursor-${offset + n}` : "",
  });

const provider = (fetchImpl: typeof fetch, cap: number, apiKey: string | undefined = "test-key") => {
  const meter = memoryMeter(cap);
  const p = new TwitterApiProvider({ apiKey, meter, fetchImpl, intervalMs: 0, retryDelaysMs: [0, 0] });
  return { p, meter };
};

const since = new Date(now.getTime() - 24 * 3600_000);

describe("cap enforcement", () => {
  it("never spends past the cap and doesn't make the refused call", async () => {
    let offset = 0;
    const api = fakeApi(() => {
      offset += 20;
      return searchPage(20, true, offset);
    });
    // Cap of 1,000 credits allows three worst-case pages (300 each), not four.
    const { p, meter } = provider(api.fetchImpl, 1000);
    const posts = await p.getPostsFrom(["alpha"], since, now, 500);
    expect(api.urls).toHaveLength(3);
    expect(meter.used()).toBe(900);
    expect(meter.used()).toBeLessThanOrEqual(1000);
    expect(posts).toHaveLength(60);
    expect(p.report.truncated).toBe(true);
  });

  it("settles to the real cost when a page is short", async () => {
    const api = fakeApi(() => searchPage(3, false));
    const { p, meter } = provider(api.fetchImpl, 3000);
    await p.getPostsFrom(["alpha"], since, now, 200);
    // Four time slices, one call each, three posts each: 4 × 45 credits.
    expect(api.urls).toHaveLength(4);
    expect(meter.used()).toBe(4 * PRICING.posts(3));
  });

  it("charges the minimum for an empty page", async () => {
    const api = fakeApi(() => searchPage(0, false));
    const { p, meter } = provider(api.fetchImpl, 3000);
    await p.getPostsFrom(["alpha"], since, now, 200);
    expect(meter.used()).toBe(4 * PRICING.minimum);
  });

  it("records failed calls and releases their reservation", async () => {
    const api = fakeApi(() => json(503, { error: 503, message: "busy" }));
    const { p, meter } = provider(api.fetchImpl, 3000);
    const posts = await p.getPostsFrom(["alpha"], since, now, 200);
    expect(posts).toEqual([]);
    // 4 slices × 3 attempts each, all failed, none charged, all recorded.
    expect(api.urls).toHaveLength(12);
    expect(meter.calls()).toBe(4);
    expect(meter.used()).toBe(0);
    expect(p.report.failures).toHaveLength(4);
  });
});

describe("retries", () => {
  it("retries 429 twice, then succeeds", async () => {
    const api = fakeApi((_, call) => (call <= 2 ? json(429, {}) : searchPage(1, false)));
    const { p } = provider(api.fetchImpl, 3000);
    const posts = await p.getPostsFrom(["alpha"], new Date(now.getTime() - 60_000), now, 200);
    expect(api.urls.length).toBeGreaterThanOrEqual(3);
    expect(posts.length).toBeGreaterThan(0);
  });

  it("doesn't retry a 400; the other slices still run", async () => {
    const api = fakeApi((_, call) => (call === 1 ? json(400, { detail: "bad" }) : searchPage(2, false, call * 10)));
    const { p } = provider(api.fetchImpl, 3000);
    const posts = await p.getPostsFrom(["alpha"], since, now, 200);
    expect(api.urls).toHaveLength(4);
    expect(posts).toHaveLength(6);
  });

  it("stops at once on 402 (out of credits)", async () => {
    const api = fakeApi(() => json(402, { message: "Credits is not enough" }));
    const { p } = provider(api.fetchImpl, 3000);
    await expect(p.getPostsFrom(["alpha"], since, now, 200)).rejects.toBeInstanceOf(XUnavailableError);
    expect(api.urls).toHaveLength(1);
  });

  it("keeps posts already fetched when credits run out mid-run", async () => {
    const api = fakeApi((_, call) => (call === 1 ? searchPage(5, false) : json(402, {})));
    const { p } = provider(api.fetchImpl, 3000);
    const posts = await p.getPostsFrom(["alpha"], since, now, 200);
    expect(posts).toHaveLength(5);
    expect(p.report.truncated).toBe(true);
  });
});

describe("real-world shapes", () => {
  // Seen live: quoting a deleted or private post gives an empty placeholder.
  const placeholderQuote = { type: "tweet", id: "2128116221245899092", url: "", text: "", createdAt: "", author: {} };

  it("treats an unavailable quoted post as no quote, keeping the post", async () => {
    const withQuote = { ...tweet("2001"), quoted_tweet: placeholderQuote };
    const api = fakeApi(() => json(200, { tweets: [withQuote], has_next_page: false, next_cursor: "" }));
    const { p } = provider(api.fetchImpl, 3000);
    const posts = await p.getPostsFrom(["alpha"], new Date(now.getTime() - 60_000), now, 200);
    expect(posts).toHaveLength(1);
    expect(posts[0]!.quoted).toBeNull();
  });

  it("skips a malformed post without losing the page, and still pays for it", async () => {
    const broken = { id: "2002", text: "no author or date" };
    const api = fakeApi(() =>
      json(200, { status: "success", data: { tweets: [tweet("2003"), broken] }, has_next_page: false, next_cursor: "" }),
    );
    const { p, meter } = provider(api.fetchImpl, 3000);
    const posts = await p.getRecentPosts("alpha", 20);
    expect(posts.map((x) => x.id)).toEqual(["x:2003"]);
    expect(p.report.skippedPosts).toBe(1);
    expect(meter.used()).toBe(PRICING.posts(2));
  });

  it("charges by the raw post count when a whole response is malformed", async () => {
    const api = fakeApi(() => json(200, { status: "success", data: { tweets: "not-a-list" } }));
    const { p, meter } = provider(api.fetchImpl, 3000);
    await expect(p.getRecentPosts("alpha", 20)).rejects.toThrow(/Unexpected response/);
    expect(meter.used()).toBe(PRICING.minimum);
  });
});

describe("recent posts", () => {
  const lastTweets = (n: number, offset: number, retweets: boolean) =>
    json(200, {
      status: "success",
      data: { tweets: Array.from({ length: n }, (_, i) => ({ ...tweet(String(3000 + offset + i)), isRetweet: retweets })) },
      has_next_page: true,
      next_cursor: `c${offset + n}`,
    });

  it("stops after ceil(limit / 20) pages even when every post is a repost", async () => {
    const api = fakeApi((_, call) => lastTweets(20, call * 20, true));
    const { p, meter } = provider(api.fetchImpl, 10_000);
    const posts = await p.getRecentPosts("alpha", 40);
    expect(api.urls).toHaveLength(2);
    expect(posts).toHaveLength(40);
    expect(meter.used()).toBe(PRICING.posts(40));
  });

  it("keeps the pages it has when the cap is reached part way", async () => {
    const api = fakeApi((_, call) => lastTweets(20, call * 20, false));
    const { p } = provider(api.fetchImpl, PRICING.posts(20) + 10);
    const posts = await p.getRecentPosts("alpha", 40);
    expect(posts).toHaveLength(20);
  });
});

describe("without a key", () => {
  it("fails with XUnavailableError and makes no request", async () => {
    const api = fakeApi(() => searchPage(1, false));
    const { p } = provider(api.fetchImpl, 3000, "");
    await expect(p.getProfile("alpha")).rejects.toMatchObject({ reason: "no_key" });
    expect(api.urls).toHaveLength(0);
  });
});

describe("normalizing", () => {
  it("parses X's date format", () => {
    expect(parseXDate("Tue Dec 10 07:00:30 +0000 2024").toISOString()).toBe("2024-12-10T07:00:30.000Z");
    expect(parseXDate("Tue Dec 10 08:00:30 +0100 2024").toISOString()).toBe("2024-12-10T07:00:30.000Z");
  });

  it("expands t.co links and keeps the original link", () => {
    const linked = samplePosts.find((p) => p.link)!;
    const item = normalizeTweet(apiTweetOf(linked, now) as ApiTweet);
    expect(item.text).toContain(linked.link);
    expect(item.text).not.toContain("t.co");
    expect(item.links).toEqual([linked.link]);
    expect(item.id).toBe(`x:${linked.id}`);
  });

  it("prices followings by page size", () => {
    expect(PRICING.following(200)).toBe(200);
    expect(PRICING.following(150)).toBe(300);
    expect(PRICING.following(10)).toBe(60);
    expect(Math.max(...Array.from({ length: 201 }, (_, n) => PRICING.following(n)))).toBe(PRICING.followingWorstCase);
  });
});
