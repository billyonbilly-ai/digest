import { describe, expect, it } from "vitest";
import type { NewsItem, PostItem } from "@/lib/sources/types";
import { clean, dedupe, isThinPost, matchInterest, relativeEngagement, similarity } from "./clean";

const end = new Date("2027-01-05T19:00:00Z");
const start = new Date("2027-01-04T19:00:00Z");
const hoursAgo = (h: number) => new Date(end.getTime() - h * 3600_000).toISOString();

let n = 0;
const post = (o: Partial<PostItem> & { handle?: string; likes?: number; followers?: number } = {}): PostItem => ({
  kind: "post",
  id: o.id ?? `x:${++n}`,
  url: "https://x.com/a/status/1",
  text: o.text ?? `A reasonably long post about something number ${n}`,
  author: { handle: o.handle ?? "alice", name: "Alice", avatarUrl: null, followers: o.followers ?? 1000 },
  publishedAt: o.publishedAt ?? hoursAgo(2),
  links: o.links ?? [],
  engagement: { likes: o.likes ?? 10, reposts: 0, replies: 0, quotes: 0, views: 0 },
  quoted: o.quoted ?? null,
  lang: "en",
});
const news = (text: string, o: Partial<NewsItem> = {}): NewsItem => ({
  kind: "news",
  id: o.id ?? `news:${++n}`,
  url: o.url ?? `https://example.com/${n}`,
  text,
  outlet: o.outlet ?? "Daily Example",
  publishedAt: o.publishedAt ?? hoursAgo(3),
  interest: o.interest ?? "Lagos transport",
});
const interests = [
  { label: "Lagos transport", searchQuery: "Lagos rail OR BRT", weight: 5 },
  { label: "Afrobeats", searchQuery: "Afrobeats", weight: 2 },
];

describe("filters", () => {
  it("thin posts: under 5 words with no link or quote", () => {
    expect(isThinPost(post({ text: "gm everyone" }))).toBe(true);
    expect(isThinPost(post({ text: "gm https://t.co/x", links: ["https://a.b"] }))).toBe(false);
    expect(isThinPost(post({ text: "This.", quoted: { handle: "b", text: "x", url: "u" } }))).toBe(false);
    expect(isThinPost(post({ text: "Five whole words right here" }))).toBe(false);
  });

  it("near-identical headlines count as one", () => {
    expect(similarity("Lagos Red Line opens to passengers", "Lagos Red Line opens to passengers today")).toBeGreaterThan(0.75);
    const kept = dedupe([
      news("Lagos Red Line opens to passengers", { outlet: "A" }),
      news("Lagos Red Line opens to passengers today", { outlet: "B" }),
      news("Naira falls against the dollar"),
    ]);
    expect(kept).toHaveLength(2);
  });

  it("the same post twice, or the same link twice, is kept once", () => {
    const p = post({ id: "x:dup" });
    expect(dedupe([p, { ...p }])).toHaveLength(1);
    expect(dedupe([news("One", { url: "https://s/1" }), news("Two entirely different", { url: "https://s/1" })])).toHaveLength(1);
  });
});

describe("relativeEngagement", () => {
  it("rates a post against its author's usual, not raw size", () => {
    const big = Array.from({ length: 5 }, () => post({ handle: "big", followers: 1_000_000, likes: 5000 }));
    const small = [post({ handle: "small", followers: 2000, likes: 10 }), post({ handle: "small", followers: 2000, likes: 10 })];
    const breakout = post({ handle: "small", followers: 2000, likes: 200 });
    const r = relativeEngagement([...big, ...small, breakout]);
    expect(r.get(breakout.id)!).toBeGreaterThan(r.get(big[0]!.id)!);
  });
});

describe("matchInterest", () => {
  it("matches posts by label or query words, and news by its own interest", () => {
    expect(matchInterest(post({ text: "The BRT lanes on Ikorodu Road are closed today" }), interests)?.label).toBe("Lagos transport");
    expect(matchInterest(post({ text: "Unrelated thoughts on gardening and tomatoes" }), interests)).toBeNull();
    expect(matchInterest(news("x", { interest: "Afrobeats" }), interests)?.label).toBe("Afrobeats");
  });
});

describe("clean", () => {
  it("drops thin posts and duplicates, ranks, and limits per author", () => {
    const items = [
      ...Array.from({ length: 10 }, (_, i) => post({ handle: "noisy", text: `Noisy account update number ${i} about ${"x".repeat(i)}` })),
      post({ handle: "quiet", text: "Lagos rail service extended to Ikeja from Monday" }),
      post({ handle: "quiet", text: "ok" }),
      news("Lagos Red Line opens"),
    ];
    const r = clean(items, { interests, window: { start, end }, perAuthor: 3 });
    expect(r.dropped.thin).toBe(1);
    expect(r.items.filter((s) => s.item.kind === "post" && s.item.author.handle === "noisy")).toHaveLength(3);
    expect(r.items[0]!.interest).toBe("Lagos transport");
    expect(r.items.length).toBe(5);
  });

  it("keeps at most maxItems", () => {
    const items = Array.from({ length: 50 }, (_, i) => post({ handle: `h${i}`, text: `Distinct item ${i} ${"word ".repeat(5)}${i * 7919}` }));
    expect(clean(items, { interests, window: { start, end }, maxItems: 20 }).items).toHaveLength(20);
  });

  it("prefers recent items when everything else is equal", () => {
    const old = post({ handle: "a", publishedAt: hoursAgo(23), text: "Older statement about the economy today" });
    const fresh = post({ handle: "b", publishedAt: hoursAgo(1), text: "Newer statement about the weather tonight" });
    const r = clean([old, fresh], { interests: [], window: { start, end } });
    expect(r.items[0]!.item.id).toBe(fresh.id);
  });
});
