import { describe, expect, it } from "vitest";
import { buildSearchCells, chunkHandles, MAX_QUERY_LENGTH, timeSlices } from "./query";

const longHandles = (n: number) => Array.from({ length: n }, (_, i) => `h${String(i).padStart(2, "0")}_xxxxxxxxxxx`); // 15 chars

describe("buildSearchCells", () => {
  const until = new Date("2026-12-15T19:00:00Z");
  const since = new Date(until.getTime() - 24 * 3600_000);

  it("keeps every query within 512 characters for 30 maximum-length handles", () => {
    const handles = longHandles(30);
    expect(handles.every((h) => h.length === 15)).toBe(true);
    const cells = buildSearchCells(handles, since, until, 4);
    expect(cells.length).toBeGreaterThan(0);
    for (const cell of cells) expect(cell.query.length).toBeLessThanOrEqual(MAX_QUERY_LENGTH);
  });

  it("includes each handle exactly once per time slice", () => {
    const handles = longHandles(30);
    const cells = buildSearchCells(handles, since, until, 4);
    const bySlice = new Map<number, string[]>();
    for (const c of cells) bySlice.set(c.since.getTime(), [...(bySlice.get(c.since.getTime()) ?? []), ...c.handles]);
    expect(bySlice.size).toBe(4);
    for (const list of bySlice.values()) expect([...list].sort()).toEqual([...handles].sort());
  });

  it("uses as few chunks as fit", () => {
    const chunks = chunkHandles(longHandles(30), 70);
    // Each handle adds at most 24 characters ("from:" + 15 + " OR "), so ~18 fit.
    expect(chunks.length).toBe(2);
  });

  it("writes the filters and the window into the query", () => {
    const [cell] = buildSearchCells(["Alpha", "beta"], since, until, 1);
    expect(cell!.query).toBe(
      `(from:alpha OR from:beta) -filter:replies -filter:retweets since_time:${since.getTime() / 1000} until_time:${until.getTime() / 1000}`,
    );
  });

  it("drops duplicate handles regardless of case", () => {
    expect(chunkHandles(["Alpha", "alpha", "BETA"], 60).flat()).toEqual(["alpha", "beta"]);
  });

  it("returns nothing for an empty window or no handles", () => {
    expect(buildSearchCells(["a"], until, since, 4)).toEqual([]);
    expect(buildSearchCells([], since, until, 4)).toEqual([]);
  });
});

describe("timeSlices", () => {
  it("covers the window exactly, with no gaps or overlaps", () => {
    const since = new Date("2026-12-14T19:00:00Z");
    const until = new Date("2026-12-15T19:00:00Z");
    const slices = timeSlices(since, until, 4);
    expect(slices).toHaveLength(4);
    expect(slices[0]!.since).toEqual(since);
    expect(slices.at(-1)!.until).toEqual(until);
    for (let i = 1; i < slices.length; i++) expect(slices[i]!.since).toEqual(slices[i - 1]!.until);
  });
});
