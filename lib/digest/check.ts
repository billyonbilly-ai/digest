// Citation checking, in code. Every paragraph must cite at least one item
// that was really in the input; unknown IDs are removed.
import { z } from "zod";

export const citedText = z.object({
  text: z.string().min(1),
  sourceIds: z.array(z.string()),
});

export const essaySchema = z.object({
  title: z.string().min(1).max(140),
  summary: z.string().min(1),
  sections: z
    .array(z.object({ heading: z.string().min(1), paragraphs: z.array(citedText) }))
    .min(1),
  alsoNoted: z.array(citedText).max(8),
});
export type Essay = z.infer<typeof essaySchema>;
export type CitedText = z.infer<typeof citedText>;

/** Where an uncited paragraph sits, so a repaired one can go back in place. */
export type ParagraphRef = { section: number; paragraph: number; text: string };

export type CheckResult = {
  essay: Essay;
  /** Paragraphs left with no valid source. */
  uncited: ParagraphRef[];
  removedIds: string[];
};

const ID_IN_TEXT = /\s*[[(](?:[pn]\d+(?:\s*,\s*)?)+[\])]/g;

/** Removes stray "[p3]" or "(n1, p2)" markers the model left in prose. */
export function stripMarkers(text: string): string {
  return text.replace(ID_IN_TEXT, "").replace(/\s{2,}/g, " ").trim();
}

function keepKnown(ids: string[], known: Set<string>, removed: string[]): string[] {
  const out: string[] = [];
  for (const raw of ids) {
    const id = raw.trim().replace(/^\[|\]$/g, "");
    if (known.has(id)) {
      if (!out.includes(id)) out.push(id);
    } else removed.push(raw);
  }
  return out;
}

/**
 * Filters every sourceIds list to known IDs. Paragraphs with nothing left
 * are reported in `uncited` (the caller regenerates them once, then drops
 * them); "also noted" lines with nothing left are dropped straight away.
 */
export function checkCitations(essay: Essay, knownIds: Iterable<string>): CheckResult {
  const known = new Set(knownIds);
  const removedIds: string[] = [];
  const uncited: ParagraphRef[] = [];
  const sections = essay.sections.map((s, si) => ({
    heading: s.heading.trim(),
    paragraphs: s.paragraphs.map((p, pi) => {
      const text = stripMarkers(p.text);
      const sourceIds = keepKnown(p.sourceIds, known, removedIds);
      if (!sourceIds.length) uncited.push({ section: si, paragraph: pi, text });
      return { text, sourceIds };
    }),
  }));
  const alsoNoted = essay.alsoNoted
    .map((a) => ({ text: stripMarkers(a.text), sourceIds: keepKnown(a.sourceIds, known, removedIds) }))
    .filter((a) => a.sourceIds.length > 0 && a.text)
    .slice(0, 5);
  return { essay: { ...essay, sections, alsoNoted }, uncited, removedIds };
}

/**
 * Puts repaired paragraphs back (checked again) and drops any paragraph
 * still without a valid source, then any section left empty.
 */
export function applyRepairs(
  checked: CheckResult,
  repairs: CitedText[] | null,
  knownIds: Iterable<string>,
): { essay: Essay; dropped: number } {
  const known = new Set(knownIds);
  const ignored: string[] = [];
  const sections = checked.essay.sections.map((s) => ({ ...s, paragraphs: s.paragraphs.map((p) => ({ ...p })) }));
  checked.uncited.forEach((ref, i) => {
    const fix = repairs?.[i];
    const target = sections[ref.section]!.paragraphs[ref.paragraph]!;
    if (!fix) return;
    target.text = stripMarkers(fix.text) || target.text;
    target.sourceIds = keepKnown(fix.sourceIds, known, ignored);
  });
  let dropped = 0;
  const kept = sections
    .map((s) => ({
      ...s,
      paragraphs: s.paragraphs.filter((p) => {
        const ok = p.sourceIds.length > 0 && p.text.length > 0;
        if (!ok) dropped += 1;
        return ok;
      }),
    }))
    .filter((s) => s.paragraphs.length > 0);
  return { essay: { ...checked.essay, sections: kept }, dropped };
}

/** Every ID the finished essay cites, in first-use order. */
export function citedIds(essay: Essay): string[] {
  const out: string[] = [];
  const add = (ids: string[]) => ids.forEach((id) => out.includes(id) || out.push(id));
  essay.sections.forEach((s) => s.paragraphs.forEach((p) => add(p.sourceIds)));
  essay.alsoNoted.forEach((a) => add(a.sourceIds));
  return out;
}

export const wordCount = (essay: Essay) =>
  [essay.summary, ...essay.sections.flatMap((s) => s.paragraphs.map((p) => p.text))]
    .join(" ")
    .split(/\s+/)
    .filter(Boolean).length;
