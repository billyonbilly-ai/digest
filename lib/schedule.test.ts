import { describe, expect, it } from "vitest";
import { addDays, isValidTime, isValidTimeZone, localDate, nextRunAt, zonedTimeToUtc } from "./schedule";

const iso = (d: Date) => d.toISOString();

describe("nextRunAt", () => {
  it("Lagos, before 8pm: today at 19:00 UTC", () => {
    expect(iso(nextRunAt("Africa/Lagos", "20:00", new Date("2026-12-15T12:00:00Z")))).toBe("2026-12-15T19:00:00.000Z");
  });

  it("Lagos, after 8pm: tomorrow", () => {
    expect(iso(nextRunAt("Africa/Lagos", "20:00", new Date("2026-12-15T19:30:00Z")))).toBe("2026-12-16T19:00:00.000Z");
  });

  it("is strictly after: exactly at run time gives tomorrow", () => {
    expect(iso(nextRunAt("Africa/Lagos", "20:00", new Date("2026-12-15T19:00:00Z")))).toBe("2026-12-16T19:00:00.000Z");
  });

  it("uses the local date, not the UTC date, near midnight", () => {
    // 23:30 UTC on the 15th is 00:30 on the 16th in Lagos.
    expect(iso(nextRunAt("Africa/Lagos", "07:00", new Date("2026-12-15T23:30:00Z")))).toBe("2026-12-16T06:00:00.000Z");
    // 03:00 UTC on the 16th is still the 15th in Los Angeles.
    expect(iso(nextRunAt("America/Los_Angeles", "20:00", new Date("2026-12-16T03:00:00Z")))).toBe("2026-12-16T04:00:00.000Z");
  });

  it("handles a time zone ahead of UTC by a non-whole hour", () => {
    expect(iso(nextRunAt("Asia/Kathmandu", "20:00", new Date("2026-12-15T00:00:00Z")))).toBe("2026-12-15T14:15:00.000Z");
  });

  it("follows daylight saving: New York before and after the spring change", () => {
    // 2027-03-14: clocks go from 02:00 EST to 03:00 EDT.
    expect(iso(nextRunAt("America/New_York", "20:00", new Date("2027-03-13T12:00:00Z")))).toBe("2027-03-14T01:00:00.000Z");
    expect(iso(nextRunAt("America/New_York", "20:00", new Date("2027-03-14T12:00:00Z")))).toBe("2027-03-15T00:00:00.000Z");
  });

  it("a time that doesn't exist (spring forward) runs just after the gap", () => {
    expect(iso(zonedTimeToUtc("2027-03-14", "02:30", "America/New_York"))).toBe("2027-03-14T07:30:00.000Z"); // 03:30 EDT
  });

  it("a time that happens twice (fall back) runs the first time", () => {
    // 2026-11-01: 01:30 happens in EDT (05:30Z) and again in EST (06:30Z).
    expect(iso(zonedTimeToUtc("2026-11-01", "01:30", "America/New_York"))).toBe("2026-11-01T05:30:00.000Z");
  });

  it("London across the autumn change keeps 8pm local", () => {
    expect(iso(nextRunAt("Europe/London", "20:00", new Date("2026-10-24T21:00:00Z")))).toBe("2026-10-25T20:00:00.000Z");
    expect(iso(nextRunAt("Europe/London", "20:00", new Date("2026-10-23T12:00:00Z")))).toBe("2026-10-23T19:00:00.000Z");
  });

  it("runs every day: a run never moves next_run_at to the same instant", () => {
    let t = new Date("2026-12-31T19:00:00Z");
    for (let i = 0; i < 400; i++) {
      const next = nextRunAt("Africa/Lagos", "20:00", t);
      expect(next.getTime() - t.getTime()).toBe(24 * 3600_000);
      t = next;
    }
  });
});

describe("helpers", () => {
  it("adds days across month and year ends", () => {
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(addDays("2027-03-01", -1)).toBe("2027-02-28");
  });

  it("validates times and zones", () => {
    expect(isValidTime("20:00")).toBe(true);
    expect(isValidTime("24:00")).toBe(false);
    expect(isValidTime("8:00")).toBe(false);
    expect(isValidTimeZone("Africa/Lagos")).toBe(true);
    expect(isValidTimeZone("Mars/Olympus")).toBe(false);
  });

  it("localDate is in the zone, not UTC", () => {
    expect(localDate("Pacific/Kiritimati", new Date("2026-12-15T11:00:00Z"))).toBe("2026-12-16");
  });
});
