import { describe, expect, it } from "vitest";
import { fetchNews, feedUrl, parseFeed } from "./news";

const rss = (items: string) => `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0"><channel><title>Search</title>${items}</channel></rss>`;

const item = (title: string, outlet: string, link: string, date: string) => `
<item><title>${title}</title><link>${link}</link><pubDate>${date}</pubDate>
<source url="https://outlet.example">${outlet}</source></item>`;

describe("parseFeed", () => {
  it("splits the outlet off the headline", () => {
    const [n] = parseFeed(
      rss(item("Blue Line extension opens Monday - Lagos Daily", "Lagos Daily", "https://news.example/a", "Tue, 15 Dec 2026 14:00:00 GMT")),
      "Lagos transport",
    );
    expect(n).toMatchObject({
      kind: "news",
      text: "Blue Line extension opens Monday",
      outlet: "Lagos Daily",
      url: "https://news.example/a",
      publishedAt: "2026-12-15T14:00:00.000Z",
      interest: "Lagos transport",
    });
    expect(n!.id).toMatch(/^news:[0-9a-f]{12}$/);
  });

  it("decodes entities in headlines", () => {
    const [n] = parseFeed(rss(item("Banks &amp; fintechs: what&#39;s next - Wire", "Wire", "https://news.example/b", "Tue, 15 Dec 2026 14:00:00 GMT")), "x");
    expect(n!.text).toBe("Banks & fintechs: what's next");
  });

  it("treats a feed with no items as empty, not an error", () => {
    expect(parseFeed(rss(""), "x")).toEqual([]);
  });

  it("rejects something that isn't RSS", () => {
    expect(() => parseFeed("<html><body>blocked</body></html>", "x")).toThrow();
  });
});

describe("fetchNews", () => {
  const window = { since: new Date("2026-12-14T19:00:00Z"), until: new Date("2026-12-15T19:00:00Z") };

  it("keeps going when one feed fails, and reports it", async () => {
    const fetchImpl = (async (url: string) => {
      if (String(url).includes("broken")) return new Response("nope", { status: 503 });
      return new Response(rss(item("Fine - Outlet", "Outlet", `https://news.example/${Math.random()}`, "Tue, 15 Dec 2026 14:00:00 GMT")));
    }) as unknown as typeof fetch;
    const r = await fetchNews(
      [
        { label: "Good", searchQuery: "good" },
        { label: "Broken", searchQuery: "broken" },
      ],
      window,
      fetchImpl,
    );
    expect(r.items).toHaveLength(1);
    expect(r.failures).toEqual([{ interest: "Broken", message: "HTTP 503" }]);
  });

  it("drops items outside the window", async () => {
    const fetchImpl = (async () =>
      new Response(
        rss(
          item("In - O", "O", "https://news.example/in", "Tue, 15 Dec 2026 14:00:00 GMT") +
            item("Old - O", "O", "https://news.example/old", "Sun, 13 Dec 2026 14:00:00 GMT"),
        ),
      )) as unknown as typeof fetch;
    const r = await fetchNews([{ label: "L", searchQuery: "q" }], window, fetchImpl);
    expect(r.items.map((i) => i.text)).toEqual(["In"]);
  });

  it("asks Google News for the last day in the configured locale", () => {
    const url = new URL(feedUrl("Lagos transport"));
    expect(url.searchParams.get("q")).toBe("Lagos transport when:1d");
    expect(url.searchParams.get("gl")).toBe("NG");
  });
});
