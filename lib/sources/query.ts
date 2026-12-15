// Builds batched X searches: (from:a OR from:b ...) plus filters and a time
// window, each at most 512 characters, one per chunk of handles per slice.

export const MAX_QUERY_LENGTH = 512;

export type SearchCell = { query: string; handles: string[]; since: Date; until: Date };

const unix = (d: Date) => Math.floor(d.getTime() / 1000);

function suffix(since: Date, until: Date) {
  return ` -filter:replies -filter:retweets since_time:${unix(since)} until_time:${unix(until)}`;
}

function group(handles: string[]) {
  return `(${handles.map((h) => `from:${h}`).join(" OR ")})`;
}

/** Packs handles greedily into groups whose full query fits the limit. */
export function chunkHandles(handles: string[], suffixLength: number, limit = MAX_QUERY_LENGTH): string[][] {
  const unique = [...new Set(handles.map((h) => h.toLowerCase()))];
  const chunks: string[][] = [];
  let current: string[] = [];
  for (const handle of unique) {
    const candidate = [...current, handle];
    if (current.length > 0 && group(candidate).length + suffixLength > limit) {
      chunks.push(current);
      current = [handle];
    } else {
      current = candidate;
    }
  }
  if (current.length) chunks.push(current);
  for (const chunk of chunks) {
    if (group(chunk).length + suffixLength > limit) {
      throw new Error("A single handle doesn't fit in a search query.");
    }
  }
  return chunks;
}

/** Splits [since, until) into `count` equal windows, oldest first. */
export function timeSlices(since: Date, until: Date, count: number): { since: Date; until: Date }[] {
  const start = unix(since);
  const end = unix(until);
  if (end <= start) return [];
  const n = Math.max(1, Math.min(count, end - start));
  const step = (end - start) / n;
  return Array.from({ length: n }, (_, i) => ({
    since: new Date(Math.round(start + i * step) * 1000),
    until: new Date(Math.round(i === n - 1 ? end : start + (i + 1) * step) * 1000),
  }));
}

/** Every (chunk, slice) search needed to cover the handles over the window. */
export function buildSearchCells(handles: string[], since: Date, until: Date, slices: number): SearchCell[] {
  const windows = timeSlices(since, until, slices);
  if (!windows.length || !handles.length) return [];
  // The suffix length is the same for every window in practice; use the longest.
  const longest = Math.max(...windows.map((w) => suffix(w.since, w.until).length));
  const chunks = chunkHandles(handles, longest);
  return windows.flatMap((w) =>
    chunks.map((chunk) => ({ query: group(chunk) + suffix(w.since, w.until), handles: chunk, ...w })),
  );
}
