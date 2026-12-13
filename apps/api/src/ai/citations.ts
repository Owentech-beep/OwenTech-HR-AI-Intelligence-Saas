/**
 * Citation validation (Technical Spec §8.2 step 10, threat model T6, M5 plan §4.1 step 9).
 *
 * The model sees passages labelled S1…S6 (never database ids). Every label it lists in `citations`, and every
 * [Sx] marker in its answer text, must be one of the labels actually sent for this company's question. The
 * server then maps valid labels back to chunk ids. Anything else is treated as an invented citation.
 */
export type CitationCheck =
  | { ok: true; labels: string[] }
  | { ok: false; reason: "invalid_citation"; invalidCount: number }
  | { ok: false; reason: "uncited"; invalidCount: 0 };

/** [S1], [S1][S2] and [S1, S2] forms; the labels inside are returned in order of appearance. */
const MARKER = /\[(S\d+(?:\s*,\s*S\d+)*)\]/g;
const LABEL = /^S[1-9]\d*$/;

export function markersIn(text: string): string[] {
  const found: string[] = [];
  for (const m of text.matchAll(MARKER)) {
    for (const part of m[1]!.split(",")) found.push(part.trim());
  }
  return found;
}

export function validateCitations(
  output: { status: "answered" | "abstained"; answer: string; citations: string[] },
  allowedLabels: readonly string[],
): CitationCheck {
  const allowed = new Set(allowedLabels);
  const claimed = [...output.citations.map((c) => c.trim()), ...markersIn(output.answer)];
  const invalid = claimed.filter((label) => !LABEL.test(label) || !allowed.has(label));
  if (invalid.length > 0) return { ok: false, reason: "invalid_citation", invalidCount: invalid.length };
  const labels = [...new Set(claimed)];
  if (output.status === "answered" && labels.length === 0) {
    return { ok: false, reason: "uncited", invalidCount: 0 };
  }
  return { ok: true, labels };
}
