import { describe, expect, it } from "vitest";
import { collectFair, PAGE_SIZE, StopCollecting, type Page } from "./collect";

/** A cell that can serve `pages` full pages. */
function source(pagesPerCell: number[]) {
  const served = pagesPerCell.map(() => 0);
  const fetchPage = async (cell: number, cursor: string | null): Promise<Page<string>> => {
    const n = cursor ? Number(cursor) : 0;
    served[cell] = n + 1;
    const more = n + 1 < pagesPerCell[cell]!;
    return {
      items: Array.from({ length: PAGE_SIZE }, (_, i) => `c${cell}-p${n}-${i}`),
      nextCursor: more ? String(n + 1) : null,
    };
  };
  return { fetchPage, served };
}

describe("collectFair", () => {
  it("gives every cell a first page before any cell gets a second", async () => {
    // Cell 0 is noisy (10 pages); budget is 4 pages across 4 cells.
    const { fetchPage, served } = source([10, 3, 3, 3]);
    const r = await collectFair({ cells: 4, maxItems: 4 * PAGE_SIZE, fetchPage });
    expect(served).toEqual([1, 1, 1, 1]);
    expect(r.truncated).toBe(true);
  });

  it("gives spare budget to the cells with the fewest posts, not the noisiest", async () => {
    const { fetchPage, served } = source([10, 2, 1]);
    const r = await collectFair({ cells: 3, maxItems: 6 * PAGE_SIZE, fetchPage });
    // Round 1: one page each. Cell 2 is done. Then cells 0 and 1 alternate.
    expect(served).toEqual([3, 2, 1]);
    expect(r.items).toHaveLength(6 * PAGE_SIZE);
  });

  it("never collects more than the budget", async () => {
    const { fetchPage } = source([50, 50]);
    const r = await collectFair({ cells: 2, maxItems: 199, fetchPage });
    expect(r.items.length).toBeLessThanOrEqual(199);
  });

  it("keeps going when one cell fails", async () => {
    const r = await collectFair({
      cells: 3,
      maxItems: 1000,
      fetchPage: async (cell) => {
        if (cell === 1) throw new Error("boom");
        return { items: [`c${cell}`], nextCursor: null };
      },
    });
    expect(r.items.sort()).toEqual(["c0", "c2"]);
    expect(r.failures).toEqual([{ cell: 1, message: "boom" }]);
  });

  it("stops everything on StopCollecting and keeps what it has", async () => {
    let calls = 0;
    const r = await collectFair({
      cells: 3,
      maxItems: 1000,
      fetchPage: async (cell) => {
        calls += 1;
        if (calls === 2) throw new StopCollecting("cap");
        return { items: [`c${cell}`], nextCursor: "more" };
      },
    });
    expect(r.items).toEqual(["c0"]);
    expect(r.truncated).toBe(true);
    expect(calls).toBe(2);
  });
});
