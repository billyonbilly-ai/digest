// Turns everything gathered into the short list the writer sees. Pure code,
// no network: duplicates out, thin posts out, then a score from engagement
// (relative to what's usual for that author), interest weight and recency.
import { config } from "@/lib/config";
import type { NewsItem, PostItem, SourceItem } from "@/lib/sources/types";

export type WeightedInterest = { label: string; searchQuery: string; weight: number };
export type ScoredItem = { item: SourceItem; score: number; interest: string | null };

const URL_RE = /https?:\/\/\S+/g;

/** Lowercase words, without links or punctuation. */
export function words(text: string): string[] {
  return text
    .replace(URL_RE, " ")
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
}

/** Share of words two texts have in common (Jaccard). */
export function similarity(a: string, b: string): number {
  const x = new Set(words(a));
  const y = new Set(words(b));
  if (!x.size || !y.size) return 0;
  let shared = 0;
  for (const w of x) if (y.has(w)) shared += 1;
  return shared / (x.size + y.size - shared);
}

/** Posts under 5 words with no link and no quoted post say too little to use. */
export function isThinPost(post: PostItem): boolean {
  return words(post.text).length < 5 && post.links.length === 0 && !post.quoted;
}

export const NEAR_DUPLICATE = 0.75;

const engagementOf = (p: PostItem) =>
  p.engagement.likes + 2 * p.engagement.reposts + p.engagement.replies + 2 * p.engagement.quotes;

const median = (xs: number[]) => {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
};

/**
 * How a post did compared with that author's usual level, 0 to 1. The
 * usual level is the author's median engagement rate (per follower) in this
 * window, pulled towards everyone's median when the author posted little.
 * A big account's ordinary post doesn't outrank a small account's best one.
 */
export function relativeEngagement(posts: PostItem[]): Map<string, number> {
  const rate = (p: PostItem) => engagementOf(p) / Math.max(p.author.followers, 100);
  const global = median(posts.map(rate)) || 1e-6;
  const byAuthor = new Map<string, number[]>();
  for (const p of posts) byAuthor.set(p.author.handle, [...(byAuthor.get(p.author.handle) ?? []), rate(p)]);
  const PRIOR = 3; // as if each author had 3 more posts at the global median
  const out = new Map<string, number>();
  for (const p of posts) {
    const own = byAuthor.get(p.author.handle)!;
    const usual = (own.length * median(own) + PRIOR * global) / (own.length + PRIOR) || 1e-6;
    const relative = rate(p) / usual; // 1 = usual for them
    out.set(p.id, Math.min(1, Math.log2(1 + relative) / Math.log2(1 + 8))); // 8x usual or more = 1
  }
  return out;
}

const STOP = new Set(["the", "and", "not", "but", "all", "new", "for", "with", "news", "from", "that", "this", "into", "over", "about"]);

/** The best matching interest for an item, or null. News already knows its interest. */
export function matchInterest(item: SourceItem, interests: WeightedInterest[]): WeightedInterest | null {
  if (item.kind === "news") return interests.find((i) => i.label === item.interest) ?? null;
  const text = [item.text, item.quoted?.text ?? ""].join(" ");
  const have = new Set(words(text));
  const lower = words(text).join(" ");
  let best: WeightedInterest | null = null;
  for (const i of interests) {
    const phrase = words(i.label).join(" ");
    const terms = words(i.searchQuery).filter((w) => w.length >= 3 && !STOP.has(w) && w !== "when");
    const hit = (phrase && lower.includes(phrase)) || terms.some((t) => have.has(t));
    if (hit && (!best || i.weight > best.weight)) best = i;
  }
  return best;
}

/** Drops exact repeats and near-identical headlines or posts, keeping the stronger one. */
export function dedupe(items: SourceItem[]): SourceItem[] {
  const strength = (i: SourceItem) => (i.kind === "post" ? engagementOf(i) : 0);
  const seenIds = new Set<string>();
  const seenUrls = new Set<string>();
  const kept: SourceItem[] = [];
  const sorted = [...items].sort((a, b) => strength(b) - strength(a) || a.publishedAt.localeCompare(b.publishedAt));
  for (const item of sorted) {
    if (seenIds.has(item.id)) continue;
    if (item.kind === "news" && seenUrls.has(item.url)) continue;
    if (kept.some((k) => k.kind === item.kind && similarity(k.text, item.text) >= NEAR_DUPLICATE)) continue;
    seenIds.add(item.id);
    if (item.kind === "news") seenUrls.add(item.url);
    kept.push(item);
  }
  return kept;
}

const sourceKey = (i: SourceItem) => (i.kind === "post" ? `@${i.author.handle}` : `outlet:${(i as NewsItem).outlet ?? "?"}`);

export type CleanResult = {
  items: ScoredItem[];
  dropped: { duplicates: number; thin: number; overLimit: number };
};

/**
 * The whole cleaning step. Score = 45% engagement relative to the author's
 * usual (news, which has none, gets a neutral 0.5), 35% interest weight
 * (unmatched posts from chosen accounts still get 0.4), 20% recency.
 */
export function clean(
  all: SourceItem[],
  opts: { interests: WeightedInterest[]; window: { start: Date; end: Date }; maxItems?: number; perAuthor?: number },
): CleanResult {
  const maxItems = opts.maxItems ?? config.digest.maxItems;
  const perAuthor = opts.perAuthor ?? config.digest.perAuthor;

  const unique = dedupe(all);
  const duplicates = all.length - unique.length;
  const useful = unique.filter((i) => i.kind === "news" || !isThinPost(i));
  const thin = unique.length - useful.length;

  const posts = useful.filter((i): i is PostItem => i.kind === "post");
  const engagement = relativeEngagement(posts);
  const span = Math.max(1, opts.window.end.getTime() - opts.window.start.getTime());

  const scored: ScoredItem[] = useful.map((item) => {
    const interest = matchInterest(item, opts.interests);
    const e = item.kind === "post" ? (engagement.get(item.id) ?? 0) : 0.5;
    const w = interest ? interest.weight / 5 : 0.4;
    const age = (opts.window.end.getTime() - new Date(item.publishedAt).getTime()) / span;
    const r = 1 - Math.min(1, Math.max(0, age));
    return { item, interest: interest?.label ?? null, score: 0.45 * e + 0.35 * w + 0.2 * r };
  });
  scored.sort((a, b) => b.score - a.score || a.item.id.localeCompare(b.item.id));

  const perSource = new Map<string, number>();
  const items: ScoredItem[] = [];
  let overLimit = 0;
  for (const s of scored) {
    const key = sourceKey(s.item);
    const n = perSource.get(key) ?? 0;
    if (n >= perAuthor || items.length >= maxItems) {
      overLimit += 1;
      continue;
    }
    perSource.set(key, n + 1);
    items.push(s);
  }
  return { items, dropped: { duplicates, thin, overLimit } };
}
