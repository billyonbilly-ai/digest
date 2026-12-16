import { expect, it } from "vitest";
import { hasCronSecret } from "./cron-auth";

const secret = "a".repeat(64);
it("accepts only the exact bearer secret", () => {
  expect(hasCronSecret(`Bearer ${secret}`, secret)).toBe(true);
  expect(hasCronSecret(`Bearer ${secret}x`, secret)).toBe(false);
  expect(hasCronSecret(secret, secret)).toBe(false);
  expect(hasCronSecret(null, secret)).toBe(false);
  expect(hasCronSecret("Bearer ", "")).toBe(false);
});
