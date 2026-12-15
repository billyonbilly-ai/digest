import { describe, expect, it } from "vitest";
import { FALLBACK_MESSAGE, authErrorMessage } from "./messages";

describe("authErrorMessage", () => {
  it("explains closed sign-ups plainly", () => {
    expect(authErrorMessage("signup_disabled")).toMatch(/Sign-ups are closed/);
  });

  it("falls back for unknown or missing codes", () => {
    expect(authErrorMessage("something_new")).toBe(FALLBACK_MESSAGE);
    expect(authErrorMessage(undefined)).toBe(FALLBACK_MESSAGE);
  });
});
