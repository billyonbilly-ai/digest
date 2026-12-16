import { expect, it } from "vitest";
import { sampleAccounts, sampleOtherFollowing, sampleReader } from "./x-sample";

// followed_accounts only accepts real X handles (1 to 15 of a-z, 0-9, _).
it("every sample handle is a valid X handle", () => {
  for (const u of [sampleReader, ...sampleAccounts, ...sampleOtherFollowing]) {
    expect(u.userName.toLowerCase(), u.userName).toMatch(/^[a-z0-9_]{1,15}$/);
  }
});
