import { describe, expect, it } from "vitest";
import { localDate } from "@/lib/schedule";
import { parseHandle } from "./types";

describe("parseHandle", () => {
  it.each([
    ["@SomeName", "somename"],
    ["somename", "somename"],
    ["  @some_name  ", "some_name"],
    ["https://x.com/SomeName", "somename"],
    ["x.com/somename/status/123", "somename"],
    ["https://twitter.com/@somename?s=21", "somename"],
    ["https://mobile.twitter.com/somename", "somename"],
  ])("accepts %s", (input, expected) => {
    expect(parseHandle(input)).toBe(expected);
  });

  it.each(["", "@", "has space", "way_too_long_handle_name", "https://x.com/home", "https://example.com/somename"])(
    "rejects %s",
    (input) => {
      expect(parseHandle(input)).toBeNull();
    },
  );
});

describe("localDate", () => {
  it("uses the user's time zone, not UTC", () => {
    const at = new Date("2026-12-15T23:30:00Z");
    expect(localDate("Africa/Lagos", at)).toBe("2026-12-16"); // UTC+1
    expect(localDate("America/New_York", at)).toBe("2026-12-15");
  });
});
