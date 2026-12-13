/**
 * The common shape both extractors produce: an ordered list of headings and paragraphs with their page
 * (PDF only). Text here is untrusted document content: it is stored and later shown as data, never logged,
 * never executed and never treated as instructions.
 */
export interface TextBlock {
  kind: "heading" | "paragraph";
  text: string;
  /** 1-based page number for PDFs; null for DOCX (Word has no fixed pages). */
  page: number | null;
}

export interface ExtractedDocument {
  /** Number of pages for PDFs; null for DOCX. */
  pageCount: number | null;
  blocks: TextBlock[];
}

/** Collapse whitespace and drop control characters (keeps the text, removes layout noise). */
export function cleanText(s: string): string {
  return (
    s
      // eslint-disable-next-line no-control-regex -- deliberately strips control and zero-width characters
      .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u00ad\u200b-\u200d\ufeff]/g, "")
      .replace(/\s+/g, " ")
      .trim()
  );
}

/** A line made only of a page number ("3", "Page 3", "Page 3 of 12", "3/12", "- 3 -"). */
export function isPageNumberLine(s: string): boolean {
  return /^[-–—\s]*(page\s*)?\d{1,4}(\s*(of|\/)\s*\d{1,4})?[-–—\s]*$/i.test(s.trim());
}
