import { describe, expect, it } from "vitest";
import { dispatchDue, type DispatchStore, type DueProfile } from "./dispatch";

/** Behaves like the tables: unique (user, date) and compare-and-set on next_run_at. */
function memoryStore(profiles: DueProfile[]) {
  const rows = profiles.map((p) => ({ ...p }));
  const digests = new Set<string>();
  const store: DispatchStore = {
    async dueProfiles(now) {
      return rows.filter((p) => new Date(p.nextRunAt) <= now).map((p) => ({ ...p }));
    },
    async insertDigest(userId, date) {
      await Promise.resolve(); // let concurrent dispatches interleave
      const key = `${userId}:${date}`;
      if (digests.has(key)) return false;
      digests.add(key);
      return true;
    },
    async advance(userId, expected, next) {
      await Promise.resolve();
      const row = rows.find((p) => p.id === userId)!;
      if (row.nextRunAt !== expected) return false;
      row.nextRunAt = next;
      return true;
    },
  };
  return { store, rows, digests };
}

const lagos = (nextRunAt: string): DueProfile => ({ id: "u1", timezone: "Africa/Lagos", digestTime: "20:00:00", nextRunAt });

describe("dispatchDue", () => {
  it("creates one digest and moves next run to tomorrow", async () => {
    const { store, rows, digests } = memoryStore([lagos("2027-01-05T19:00:00.000Z")]);
    const r = await dispatchDue(store, new Date("2027-01-05T19:02:00Z"));
    expect(r).toEqual({ created: 1, advanced: 1, skipped: 0 });
    expect([...digests]).toEqual(["u1:2027-01-05"]);
    expect(rows[0]!.nextRunAt).toBe("2027-01-06T19:00:00.000Z");
  });

  it("does nothing the second time", async () => {
    const { store, rows, digests } = memoryStore([lagos("2027-01-05T19:00:00.000Z")]);
    const now = new Date("2027-01-05T19:02:00Z");
    await dispatchDue(store, now);
    const again = await dispatchDue(store, now);
    expect(again).toEqual({ created: 0, advanced: 0, skipped: 0 });
    expect(digests.size).toBe(1);
    expect(rows[0]!.nextRunAt).toBe("2027-01-06T19:00:00.000Z");
  });

  it("run twice at the same moment, still one digest and one move", async () => {
    const { store, rows, digests } = memoryStore([lagos("2027-01-05T19:00:00.000Z")]);
    const now = new Date("2027-01-05T19:02:00Z");
    const [a, b] = await Promise.all([dispatchDue(store, now), dispatchDue(store, now)]);
    expect(a.created + b.created).toBe(1);
    expect(a.advanced + b.advanced).toBe(1);
    expect(digests.size).toBe(1);
    expect(rows[0]!.nextRunAt).toBe("2027-01-06T19:00:00.000Z");
  });

  it("skips a day that already has a digest (a manual one) but still advances", async () => {
    const { store, rows, digests } = memoryStore([lagos("2027-01-05T19:00:00.000Z")]);
    digests.add("u1:2027-01-05");
    const r = await dispatchDue(store, new Date("2027-01-05T19:02:00Z"));
    expect(r).toEqual({ created: 0, advanced: 1, skipped: 1 });
    expect(rows[0]!.nextRunAt).toBe("2027-01-06T19:00:00.000Z");
  });

  it("after downtime, makes one digest for the missed day and jumps to the future", async () => {
    const { store, rows, digests } = memoryStore([lagos("2027-01-02T19:00:00.000Z")]);
    await dispatchDue(store, new Date("2027-01-05T12:00:00Z"));
    expect([...digests]).toEqual(["u1:2027-01-02"]);
    expect(rows[0]!.nextRunAt).toBe("2027-01-05T19:00:00.000Z");
  });

  it("dates the digest by the local day it was due, even when dispatch runs after local midnight", async () => {
    const tokyo: DueProfile = { id: "u2", timezone: "Asia/Tokyo", digestTime: "23:55:00", nextRunAt: "2027-01-05T14:55:00.000Z" };
    const { store, digests } = memoryStore([tokyo]);
    await dispatchDue(store, new Date("2027-01-05T15:07:00Z")); // 00:07 on the 6th in Tokyo
    expect([...digests]).toEqual(["u2:2027-01-05"]);
  });

  it("leaves people who aren't due alone", async () => {
    const { store, digests } = memoryStore([lagos("2027-01-05T19:00:00.000Z")]);
    const r = await dispatchDue(store, new Date("2027-01-05T18:59:00Z"));
    expect(r.created).toBe(0);
    expect(digests.size).toBe(0);
  });
});
