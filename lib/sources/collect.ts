// Shares a post budget fairly across search cells (handle chunk × time
// slice). Every cell gets its first page before any cell gets a second;
// after that, the next page always goes to the cell with the fewest posts
// so far. A busy chunk or a busy hour can't take the whole budget.

export const PAGE_SIZE = 20;

export type Page<T> = { items: T[]; nextCursor: string | null };

export type CollectResult<T> = {
  items: T[];
  pages: number;
  /** Stopped early because the budget or the cap ran out. */
  truncated: boolean;
  /** Cells that failed after retries; collection carried on without them. */
  failures: { cell: number; message: string }[];
};

type CellState = { cursor: string | null; done: boolean; count: number; started: boolean };

export async function collectFair<T>(opts: {
  cells: number;
  maxItems: number;
  /** Fetch one page. Throw StopCollecting to end everything (cap, no credits). */
  fetchPage: (cell: number, cursor: string | null) => Promise<Page<T>>;
}): Promise<CollectResult<T>> {
  const state: CellState[] = Array.from({ length: opts.cells }, () => ({
    cursor: null,
    done: false,
    count: 0,
    started: false,
  }));
  const items: T[] = [];
  const failures: CollectResult<T>["failures"] = [];
  let pages = 0;
  let truncated = false;

  const next = (): number | null => {
    let best: number | null = null;
    for (let i = 0; i < state.length; i++) {
      const s = state[i]!;
      if (s.done) continue;
      if (best === null) {
        best = i;
        continue;
      }
      const b = state[best]!;
      // Unstarted cells first, then the cell with the fewest posts.
      if ((s.started ? 1 : 0) < (b.started ? 1 : 0) || (s.started === b.started && s.count < b.count)) best = i;
    }
    return best;
  };

  for (;;) {
    const cell = next();
    if (cell === null) break;
    if (items.length + PAGE_SIZE > opts.maxItems) {
      truncated = true;
      break;
    }
    const s = state[cell]!;
    s.started = true;
    try {
      const page = await opts.fetchPage(cell, s.cursor);
      pages += 1;
      items.push(...page.items);
      s.count += page.items.length;
      s.cursor = page.nextCursor;
      s.done = !page.nextCursor || page.items.length === 0;
    } catch (err) {
      if (err instanceof StopCollecting) {
        truncated = true;
        break;
      }
      s.done = true;
      failures.push({ cell, message: err instanceof Error ? err.message : String(err) });
    }
  }

  return { items, pages, truncated, failures };
}

/** Thrown by fetchPage to end collection, keeping what was gathered. */
export class StopCollecting extends Error {
  constructor(message: string) {
    super(message);
    this.name = "StopCollecting";
  }
}
