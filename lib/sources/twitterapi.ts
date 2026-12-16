// twitterapi.io: third-party, pay-as-you-go access to public X data.
// Docs: https://docs.twitterapi.io. Every call is metered (see lib/usage.ts),
// rate-limited and retried on 429/5xx.
import { z } from "zod";
import { config } from "@/lib/config";
import type { Meter } from "@/lib/usage";
import { collectFair, PAGE_SIZE, StopCollecting } from "./collect";
import { buildSearchCells } from "./query";
import { XUnavailableError, type PostItem, type XProfile, type XProvider } from "./types";

const BASE_URL = "https://api.twitterapi.io";

// Credits, from https://docs.twitterapi.io/pricing (100,000 credits = $1).
export const PRICING = {
  minimum: 15,
  perPost: 15,
  perProfile: 18,
  /** Followings are cheaper per account when the page is fuller. Minimum 60. */
  following(count: number) {
    if (count >= 200) return count;
    if (count >= 100) return 2 * count;
    return Math.max(60, 3 * count);
  },
  /** Worst case for one followings page (199 accounts at 2 credits). */
  followingWorstCase: 398,
  posts(count: number) {
    return Math.max(this.minimum, this.perPost * count);
  },
};

// --- Response schemas: only the fields we use. ------------------------------

const urlEntity = z.object({ url: z.string().optional(), expanded_url: z.string().optional() });

const apiUser = z.object({
  userName: z.string(),
  name: z.string().default(""),
  description: z.string().nullish(),
  profilePicture: z.string().nullish(),
  followers: z.number().nullish(),
  following: z.number().nullish(),
  statusesCount: z.number().nullish(),
  protected: z.boolean().nullish(),
  unavailable: z.boolean().nullish(),
});

const baseTweet = z.object({
  id: z.string(),
  url: z.string().nullish(),
  text: z.string(),
  createdAt: z.string(),
  lang: z.string().nullish(),
  likeCount: z.number().nullish(),
  retweetCount: z.number().nullish(),
  replyCount: z.number().nullish(),
  quoteCount: z.number().nullish(),
  viewCount: z.number().nullish(),
  isRetweet: z.boolean().nullish(),
  isReply: z.boolean().nullish(),
  author: apiUser,
  entities: z.object({ urls: z.array(urlEntity).nullish() }).nullish(),
});

// A quote of a deleted or private post arrives as an empty placeholder
// (no text, no author), so the quoted post is parsed separately and leniently.
const apiTweet = baseTweet.extend({ quoted_tweet: z.unknown().nullish() });
export type ApiTweet = z.infer<typeof apiTweet>;

/**
 * Posts are checked one by one: a post that doesn't fit the schema is
 * skipped and counted, instead of failing the whole page.
 */
function parseTweets(raw: unknown[] | null | undefined): { tweets: ApiTweet[]; skipped: number } {
  const tweets: ApiTweet[] = [];
  let skipped = 0;
  for (const item of raw ?? []) {
    const parsed = apiTweet.safeParse(item);
    if (parsed.success) tweets.push(parsed.data);
    else skipped += 1;
  }
  return { tweets, skipped };
}

const searchResponse = z.object({
  tweets: z.array(z.unknown()),
  has_next_page: z.boolean(),
  next_cursor: z.string().nullish(),
});

const lastTweetsResponse = z.object({
  status: z.string(),
  msg: z.string().nullish(),
  data: z.object({ tweets: z.array(z.unknown()).nullish() }).nullish(),
  has_next_page: z.boolean().nullish(),
  next_cursor: z.string().nullish(),
});

const userInfoResponse = z.object({
  status: z.string(),
  msg: z.string().nullish(),
  data: apiUser.partial({ userName: true, name: true }).nullish(),
});

const followingUser = z.object({
  screen_name: z.string(),
  name: z.string().nullish(),
  description: z.string().nullish(),
  profile_image_url_https: z.string().nullish(),
  followers_count: z.number().nullish(),
  following_count: z.number().nullish(),
  statuses_count: z.number().nullish(),
  protected: z.boolean().nullish(),
});

const followingsResponse = z.object({
  status: z.string().nullish(),
  msg: z.string().nullish(),
  followings: z.array(z.unknown()).nullish(),
});

// Paid and free (starter/bonus) credits are reported separately.
const myInfoResponse = z.object({
  recharge_credits: z.number(),
  total_bonus_credits: z.number().nullish(),
});

// --- Normalizing ----------------------------------------------------------

/** Parses X's "Tue Dec 10 07:00:30 +0000 2024" or ISO dates. */
export function parseXDate(value: string): Date {
  const m = value.match(/^\w{3} (\w{3}) (\d{1,2}) (\d{2}):(\d{2}):(\d{2}) ([+-])(\d{2})(\d{2}) (\d{4})$/);
  if (m) {
    const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
    const [, mon, day, hh, mm, ss, sign, oh, om, year] = m;
    const month = months.indexOf(mon!);
    const offset = (sign === "-" ? -1 : 1) * (Number(oh) * 60 + Number(om));
    if (month >= 0) {
      return new Date(Date.UTC(Number(year), month, Number(day), Number(hh), Number(mm), Number(ss)) - offset * 60_000);
    }
  }
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) throw new Error(`Unrecognized date: ${value}`);
  return parsed;
}

function expandLinks(text: string, urls: z.infer<typeof urlEntity>[] | null | undefined) {
  let out = text;
  const links: string[] = [];
  for (const u of urls ?? []) {
    if (!u.expanded_url) continue;
    if (u.url) out = out.split(u.url).join(u.expanded_url);
    links.push(u.expanded_url);
  }
  return { text: out, links };
}

const postUrl = (handle: string, id: string) => `https://x.com/${handle}/status/${id}`;

export function normalizeTweet(t: ApiTweet): PostItem {
  const { text, links } = expandLinks(t.text, t.entities?.urls);
  const q = baseTweet.safeParse(t.quoted_tweet);
  const quoted =
    q.success && q.data.text && q.data.author.userName
      ? {
          handle: q.data.author.userName.toLowerCase(),
          text: expandLinks(q.data.text, q.data.entities?.urls).text,
          url: q.data.url || postUrl(q.data.author.userName, q.data.id),
        }
      : null;
  return {
    kind: "post",
    id: `x:${t.id}`,
    url: t.url || postUrl(t.author.userName, t.id),
    text,
    author: {
      handle: t.author.userName.toLowerCase(),
      name: t.author.name,
      avatarUrl: t.author.profilePicture ?? null,
      followers: t.author.followers ?? 0,
    },
    publishedAt: parseXDate(t.createdAt).toISOString(),
    links,
    engagement: {
      likes: t.likeCount ?? 0,
      reposts: t.retweetCount ?? 0,
      replies: t.replyCount ?? 0,
      quotes: t.quoteCount ?? 0,
      views: t.viewCount ?? 0,
    },
    quoted,
    lang: t.lang || null,
  };
}

function normalizeUser(u: z.infer<typeof apiUser>): XProfile {
  return {
    handle: u.userName.toLowerCase(),
    displayHandle: u.userName,
    name: u.name,
    bio: u.description ?? "",
    avatarUrl: u.profilePicture ?? null,
    followers: u.followers ?? 0,
    following: u.following ?? 0,
    postsCount: u.statusesCount ?? 0,
    status: u.unavailable ? "unavailable" : u.protected ? "protected" : "active",
  };
}

function normalizeFollowing(u: z.infer<typeof followingUser>): XProfile {
  return {
    handle: u.screen_name.toLowerCase(),
    displayHandle: u.screen_name,
    name: u.name ?? u.screen_name,
    bio: u.description ?? "",
    avatarUrl: u.profile_image_url_https ?? null,
    followers: u.followers_count ?? 0,
    following: u.following_count ?? 0,
    postsCount: u.statuses_count ?? 0,
    status: u.protected ? "protected" : "active",
  };
}

// --- HTTP: pacing, retries, errors ----------------------------------------

// One pace for the whole process: limits are per API key.
let nextSlot = 0;
async function pace(intervalMs: number) {
  const now = Date.now();
  const wait = Math.max(0, nextSlot - now);
  nextSlot = Math.max(now, nextSlot) + intervalMs;
  if (wait > 0) await sleep(wait);
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

class HttpError extends Error {
  constructor(readonly status: number) {
    super(`twitterapi.io answered HTTP ${status}`);
  }
}

export type TwitterApiOptions = {
  apiKey: string | undefined;
  meter: Meter;
  intervalMs?: number;
  /** Delays before each retry of a 429/5xx. Two retries by default. */
  retryDelaysMs?: number[];
  /** Called with every raw JSON response, for saving fixtures. */
  onResponse?: (endpoint: string, body: unknown) => void;
  fetchImpl?: typeof fetch;
};

export type RunReport = {
  calls: number;
  /** Posts that didn't match the schema and were left out. */
  skippedPosts: number;
  creditsRecorded: number;
  truncated: boolean;
  failures: string[];
};

export class TwitterApiProvider implements XProvider {
  private readonly interval: number;
  private readonly retryDelays: number[];
  private readonly fetchImpl: typeof fetch;
  report: RunReport = { calls: 0, creditsRecorded: 0, skippedPosts: 0, truncated: false, failures: [] };

  constructor(private readonly opts: TwitterApiOptions) {
    this.interval = opts.intervalMs ?? config.x.requestIntervalMs;
    this.retryDelays = opts.retryDelaysMs ?? [6000, 12000];
    this.fetchImpl = opts.fetchImpl ?? fetch;
  }

  /**
   * One metered GET. Reserves `worstCase` credits first and refuses the call
   * if that would cross the cap; settles to `cost(body)` afterwards, or to 0
   * when the call failed (twitterapi.io doesn't charge failed calls).
   */
  private async call<S extends z.ZodType>(
    endpoint: string,
    params: Record<string, string>,
    schema: S,
    worstCase: number,
    cost: (body: z.infer<S>) => number,
    /** Cost read from the raw body, used when the body fails the schema. */
    rawCost: (body: unknown) => number = () => PRICING.minimum,
  ): Promise<z.infer<S>> {
    if (!this.opts.apiKey) {
      throw new XUnavailableError("No twitterapi.io key is set.", "no_key");
    }
    if (!(await this.opts.meter.reserve(worstCase))) {
      throw new CapReached();
    }
    let actual = 0;
    try {
      const body = await this.request(endpoint, params);
      this.opts.onResponse?.(endpoint, body);
      const parsed = schema.safeParse(body);
      if (!parsed.success) {
        actual = rawCost(body); // it succeeded, so it was charged
        throw new Error(`Unexpected response from ${endpoint}: ${parsed.error.issues[0]?.message ?? "invalid"}`);
      }
      actual = cost(parsed.data);
      return parsed.data;
    } finally {
      this.report.calls += 1;
      this.report.creditsRecorded += actual;
      await this.opts.meter.settle(worstCase, actual);
    }
  }

  private async request(endpoint: string, params: Record<string, string>): Promise<unknown> {
    const url = new URL(endpoint, BASE_URL);
    for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
    for (let attempt = 0; ; attempt++) {
      await pace(this.interval);
      let status = 0;
      try {
        const res = await this.fetchImpl(url, {
          headers: { "X-API-Key": this.opts.apiKey! },
          signal: AbortSignal.timeout(30_000),
          cache: "no-store",
        });
        status = res.status;
        if (res.ok) return await res.json();
        if (status === 401 || status === 403) {
          throw new XUnavailableError("twitterapi.io rejected the key. Check TWITTERAPI_IO_KEY.", "unauthorized");
        }
        if (status === 402) {
          throw new XUnavailableError("twitterapi.io is out of credits. Top up on its dashboard.", "out_of_credits");
        }
        if (status !== 429 && status < 500) throw new HttpError(status);
      } catch (err) {
        if (err instanceof XUnavailableError || err instanceof HttpError) throw err;
        // Network error or timeout: retried like a 5xx.
      }
      const delay = this.retryDelays[attempt];
      if (delay === undefined) throw new Error(`twitterapi.io failed after ${attempt + 1} attempts (${status || "network"}).`);
      await sleep(delay);
    }
  }

  async getProfile(handle: string): Promise<XProfile | null> {
    const body = await this.call("/twitter/user/info", { userName: handle }, userInfoResponse, PRICING.perProfile, () =>
      PRICING.perProfile,
    );
    if (body.status !== "success" || !body.data?.userName) {
      if (body.data?.unavailable) {
        return normalizeUser({ userName: handle, name: handle, unavailable: true });
      }
      return null;
    }
    return normalizeUser({ ...body.data, userName: body.data.userName, name: body.data.name ?? "" });
  }

  async getFollowing(handle: string): Promise<XProfile[]> {
    // One page of up to 200, by design: it's enough to suggest accounts.
    const body = await this.call(
      "/twitter/user/followings",
      { userName: handle, pageSize: "200" },
      followingsResponse,
      PRICING.followingWorstCase,
      (b) => PRICING.following(b.followings?.length ?? 0),
      (raw) => PRICING.following(rawLength(raw, "followings")),
    );
    const accounts: XProfile[] = [];
    for (const raw of body.followings ?? []) {
      const parsed = followingUser.safeParse(raw);
      if (parsed.success) accounts.push(normalizeFollowing(parsed.data));
    }
    return accounts;
  }

  /**
   * About `limit` recent posts, for inferring interests. Reposts count (what
   * someone shares says what they care about) and paging stops after
   * ceil(limit / 20) pages, whatever they contain: an account that mostly
   * reposts or replies must not page on until the cap. If the cap is reached
   * after the first page, returns what it has.
   */
  async getRecentPosts(handle: string, limit: number): Promise<PostItem[]> {
    const posts: PostItem[] = [];
    const maxPages = Math.max(1, Math.ceil(limit / PAGE_SIZE));
    let cursor = "";
    for (let page = 0; page < maxPages && posts.length < limit; page++) {
      let body;
      try {
        body = await this.call(
          "/twitter/user/last_tweets",
          { userName: handle, cursor },
          lastTweetsResponse,
          PRICING.posts(PAGE_SIZE),
          (b) => PRICING.posts(b.data?.tweets?.length ?? 0),
          (raw) => PRICING.posts(rawLength(raw, "data", "tweets")),
        );
      } catch (err) {
        if (err instanceof CapReached && page > 0) break;
        throw err;
      }
      const { tweets, skipped } = parseTweets(body.data?.tweets);
      this.report.skippedPosts += skipped;
      posts.push(...tweets.map(normalizeTweet));
      if (!body.has_next_page || !body.next_cursor || !body.data?.tweets?.length) break;
      cursor = body.next_cursor;
    }
    return posts.slice(0, limit);
  }

  async getPostsFrom(handles: string[], since: Date, until: Date, maxPosts: number): Promise<PostItem[]> {
    const cells = buildSearchCells(handles, since, until, config.x.timeSlices);
    let unavailable: XUnavailableError | null = null;

    const result = await collectFair({
      cells: cells.length,
      maxItems: maxPosts,
      fetchPage: async (i, cursor) => {
        try {
          const body = await this.call(
            "/twitter/tweet/advanced_search",
            { query: cells[i]!.query, queryType: "Latest", cursor: cursor ?? "" },
            searchResponse,
            PRICING.posts(PAGE_SIZE),
            (b) => PRICING.posts(b.tweets.length),
            (raw) => PRICING.posts(rawLength(raw, "tweets")),
          );
          const { tweets, skipped } = parseTweets(body.tweets);
          this.report.skippedPosts += skipped;
          return {
            items: tweets.filter((t) => !t.isRetweet && !t.isReply).map(normalizeTweet),
            nextCursor: body.has_next_page && body.next_cursor ? body.next_cursor : null,
          };
        } catch (err) {
          if (err instanceof CapReached) throw new StopCollecting("Daily X cap reached.");
          if (err instanceof XUnavailableError) {
            unavailable = err;
            throw new StopCollecting(err.message);
          }
          throw err;
        }
      },
    });

    this.report.truncated = result.truncated;
    this.report.failures.push(...result.failures.map((f) => f.message));
    if (unavailable && result.items.length === 0) throw unavailable;

    // Pages can overlap at window edges: keep each post once.
    const seen = new Set<string>();
    return result.items.filter((p) => (seen.has(p.id) ? false : (seen.add(p.id), true)));
  }

  /** Remaining twitterapi.io credits, paid plus bonus, for reports. Not metered. */
  async balance(): Promise<number> {
    if (!this.opts.apiKey) throw new XUnavailableError("No twitterapi.io key is set.", "no_key");
    const body = myInfoResponse.parse(await this.request("/oapi/my/info", {}));
    return body.recharge_credits + (body.total_bonus_credits ?? 0);
  }
}

/** Length of an array at a path in an unvalidated body, or 0. */
function rawLength(body: unknown, ...path: string[]): number {
  let v: unknown = body;
  for (const key of path) v = v && typeof v === "object" ? (v as Record<string, unknown>)[key] : undefined;
  return Array.isArray(v) ? v.length : 0;
}

/** The usage cap for this purpose is reached; the call was not made. */
export class CapReached extends Error {
  constructor() {
    super("Daily X usage cap reached.");
    this.name = "CapReached";
  }
}
