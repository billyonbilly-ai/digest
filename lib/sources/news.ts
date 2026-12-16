// Google News RSS: free, no key. Gives headline, outlet, link and date only,
// so items are treated as headlines, never as article text.
import { createHash } from "node:crypto";
import { XMLParser } from "fast-xml-parser";
import { config } from "@/lib/config";
import type { NewsItem } from "./types";

export type NewsInterest = { label: string; searchQuery: string };

export type NewsResult = {
  items: NewsItem[];
  /** Feeds that failed. One failing feed never fails the run. */
  failures: { interest: string; message: string }[];
};

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: "@_",
  isArray: (name) => name === "item",
});

export function feedUrl(searchQuery: string, days = 1): string {
  const { hl, gl, ceid } = config.news.locale;
  const url = new URL("https://news.google.com/rss/search");
  url.searchParams.set("q", `${searchQuery} when:${Math.max(1, Math.ceil(days))}d`);
  url.searchParams.set("hl", hl);
  url.searchParams.set("gl", gl);
  url.searchParams.set("ceid", ceid);
  return url.toString();
}

const text = (v: unknown): string => {
  if (typeof v === "string") return v;
  if (typeof v === "number") return String(v);
  if (v && typeof v === "object" && "#text" in v) return text((v as { "#text": unknown })["#text"]);
  return "";
};

/** Parses one feed. Titles arrive as "Headline - Outlet"; the outlet is split off. */
export function parseFeed(xml: string, interest: string): NewsItem[] {
  const doc = parser.parse(xml) as { rss?: { channel?: { item?: unknown[] } } };
  const raw = doc.rss?.channel?.item;
  if (!Array.isArray(raw)) {
    if (doc.rss?.channel) return []; // a valid feed with no results
    throw new Error("Not an RSS feed.");
  }
  const items: NewsItem[] = [];
  for (const entry of raw) {
    const e = entry as Record<string, unknown>;
    const link = text(e.link).trim();
    const fullTitle = decode(text(e.title)).trim();
    const outlet = decode(text(e.source)).trim() || null;
    const published = new Date(text(e.pubDate));
    if (!link || !fullTitle || Number.isNaN(published.getTime())) continue;
    const suffix = outlet ? ` - ${outlet}` : null;
    const headline = suffix && fullTitle.endsWith(suffix) ? fullTitle.slice(0, -suffix.length).trim() : fullTitle;
    items.push({
      kind: "news",
      id: `news:${createHash("sha1").update(link).digest("hex").slice(0, 12)}`,
      url: link,
      text: headline,
      outlet,
      publishedAt: published.toISOString(),
      interest,
    });
  }
  return items;
}

function decode(s: string): string {
  return s
    .replace(/&#(\d+);/g, (_, n: string) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n: string) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&nbsp;/g, " ");
}

/**
 * Fetches each interest's feed (a few at a time), keeps items published in
 * the window, and caps each feed at `config.news.perInterest`.
 */
export async function fetchNews(
  interests: NewsInterest[],
  window: { since: Date; until: Date },
  fetchImpl: typeof fetch = fetch,
): Promise<NewsResult> {
  const result: NewsResult = { items: [], failures: [] };
  const queue = [...interests];
  const worker = async () => {
    for (let next = queue.shift(); next; next = queue.shift()) {
      try {
        const days = (window.until.getTime() - window.since.getTime()) / 86_400_000;
        const res = await fetchImpl(feedUrl(next.searchQuery, days), {
          signal: AbortSignal.timeout(10_000),
          cache: "no-store",
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const items = parseFeed(await res.text(), next.label)
          .filter((i) => {
            const t = new Date(i.publishedAt).getTime();
            return t >= window.since.getTime() && t <= window.until.getTime();
          })
          .slice(0, config.news.perInterest);
        result.items.push(...items);
      } catch (err) {
        result.failures.push({ interest: next.label, message: err instanceof Error ? err.message : String(err) });
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(4, interests.length) }, worker));
  return result;
}
