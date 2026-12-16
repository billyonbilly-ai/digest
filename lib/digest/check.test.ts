import { describe, expect, it } from "vitest";
import { applyRepairs, checkCitations, citedIds, stripMarkers, type Essay } from "./check";

const essay = (over: Partial<Essay> = {}): Essay => ({
  title: "Rail fares rise as Lagos opens the Red Line",
  summary: "Lagos opened a line.",
  sections: [
    {
      heading: "Transport",
      paragraphs: [
        { text: "The Red Line opened [p1].", sourceIds: ["p1", "n2"] },
        { text: "Fares will rise.", sourceIds: ["p9"] },
      ],
    },
    { heading: "Music", paragraphs: [{ text: "A new album.", sourceIds: [] }] },
  ],
  alsoNoted: [
    { text: "Rain is coming.", sourceIds: ["n1"] },
    { text: "Made up.", sourceIds: ["x7"] },
  ],
  ...over,
});
const known = ["p1", "p2", "n1", "n2"];

describe("checkCitations", () => {
  it("keeps known IDs, removes unknown ones and lists uncited paragraphs", () => {
    const r = checkCitations(essay(), known);
    expect(r.essay.sections[0]!.paragraphs[0]!.sourceIds).toEqual(["p1", "n2"]);
    expect(r.essay.sections[0]!.paragraphs[1]!.sourceIds).toEqual([]);
    expect(r.removedIds).toEqual(["p9", "x7"]);
    expect(r.uncited.map((u) => [u.section, u.paragraph])).toEqual([
      [0, 1],
      [1, 0],
    ]);
  });

  it("drops also-noted lines with no valid source straight away", () => {
    const r = checkCitations(essay(), known);
    expect(r.essay.alsoNoted).toEqual([{ text: "Rain is coming.", sourceIds: ["n1"] }]);
  });

  it("removes ID markers left in the prose and duplicate IDs", () => {
    const r = checkCitations(essay({ sections: [{ heading: "H", paragraphs: [{ text: "Up (p1, n2) and on [p2].", sourceIds: ["p1", "p1", "[p2]"] }] }] }), known);
    expect(r.essay.sections[0]!.paragraphs[0]).toEqual({ text: "Up and on.", sourceIds: ["p1", "p2"] });
  });

  it("keeps at most 5 also-noted lines", () => {
    const many = Array.from({ length: 8 }, (_, i) => ({ text: `Line ${i}`, sourceIds: ["n1"] }));
    expect(checkCitations(essay({ alsoNoted: many }), known).essay.alsoNoted).toHaveLength(5);
  });
});

describe("applyRepairs", () => {
  it("puts repaired paragraphs back and drops ones still uncited, then empty sections", () => {
    const checked = checkCitations(essay(), known);
    const { essay: out, dropped } = applyRepairs(
      checked,
      [
        { text: "Fares will rise, the operator said.", sourceIds: ["p2"] },
        { text: "A new album.", sourceIds: ["zz"] },
      ],
      known,
    );
    expect(dropped).toBe(1);
    expect(out.sections).toHaveLength(1);
    expect(out.sections[0]!.paragraphs[1]).toEqual({ text: "Fares will rise, the operator said.", sourceIds: ["p2"] });
  });

  it("drops every uncited paragraph when the repair failed", () => {
    const { essay: out, dropped } = applyRepairs(checkCitations(essay(), known), null, known);
    expect(dropped).toBe(2);
    expect(out.sections.flatMap((s) => s.paragraphs)).toHaveLength(1);
    expect(citedIds(out)).toEqual(["p1", "n2", "n1"]);
  });

  it("every paragraph left cites at least one ID from the input", () => {
    const { essay: out } = applyRepairs(checkCitations(essay(), known), null, known);
    for (const p of out.sections.flatMap((s) => s.paragraphs)) {
      expect(p.sourceIds.length).toBeGreaterThan(0);
      for (const id of p.sourceIds) expect(known).toContain(id);
    }
  });
});

it("stripMarkers leaves ordinary brackets alone", () => {
  expect(stripMarkers("The fee (about ₦500) rose [p3].")).toBe("The fee (about ₦500) rose.");
});
