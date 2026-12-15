import { describe, expect, it } from "vitest";
import { buildInferencePrompt, cleanInference, isSensitiveLabel, MAX_INTERESTS, MIN_INTERESTS, type Inference } from "./infer";

const interest = (label: string, weight = 3, accounts: string[] = []) => ({ label, search_query: label, weight, accounts });

describe("cleanInference", () => {
  it("drops sensitive labels", () => {
    const out = cleanInference(
      { interests: [interest("Afrobeats", 5), interest("Christian music", 4), interest("Yoruba culture", 4), interest("Nigerian politics", 4)] },
      [],
    );
    const labels = out.map((i) => i.label);
    expect(labels).toContain("Afrobeats");
    expect(labels).toContain("Nigerian politics");
    expect(labels).not.toContain("Christian music");
    expect(labels).not.toContain("Yoruba culture");
  });

  it("dedupes labels case-insensitively, keeping the heaviest", () => {
    const out = cleanInference({ interests: [interest("arsenal", 2), interest("Arsenal", 5)] }, []);
    expect(out.filter((i) => i.label.toLowerCase() === "arsenal")).toEqual([
      expect.objectContaining({ label: "Arsenal", weight: 5 }),
    ]);
  });

  it("keeps only handles that are in the following list", () => {
    const [first] = cleanInference({ interests: [interest("Chess", 5, ["@GMJSindarov", "madeup"])] }, ["gmjsindarov"]);
    expect(first!.accounts).toEqual(["gmjsindarov"]);
  });

  it("tops up thin answers from the starter set and caps long ones", () => {
    expect(cleanInference({ interests: [interest("Chess", 5)] }, []).length).toBe(MIN_INTERESTS);
    const many: Inference = { interests: Array.from({ length: 25 }, (_, i) => interest(`Topic ${i}`)) };
    expect(cleanInference(many, []).length).toBe(MAX_INTERESTS);
  });
});

describe("isSensitiveLabel", () => {
  it("allows ordinary news topics", () => {
    for (const ok of ["Nigerian politics", "Premier League", "Fintech", "Health tech funding"]) {
      expect(isSensitiveLabel(ok)).toBe(false);
    }
  });
});

describe("buildInferencePrompt", () => {
  it("wraps everything in a data block, as untrusted data", () => {
    const prompt = buildInferencePrompt({ profile: null, following: [], recent: [] });
    expect(prompt.startsWith("<data>")).toBe(true);
    expect(prompt.trim().endsWith("</data>")).toBe(true);
  });
});
