import { describe, expect, it } from "vitest";
import { processDocument, type IngestionLimits } from "../src/knowledge/ingestion/extract";
import {
  IngestionError,
  INGESTION_FAILURES,
  type IngestionFailureCode,
} from "../src/knowledge/ingestion/errors";
import { inspectZip, sniff } from "../src/knowledge/ingestion/file-type";
import { decodeEntities, htmlToBlocks } from "../src/knowledge/ingestion/docx";
import {
  makeDocx,
  makeEncryptedOfficeFile,
  makeEncryptedPdf,
  makeImageOnlyPdf,
  makePdf,
  makeSaIdNumber,
  patchZipDeclaredSize,
  policySentences,
} from "./support/document-fixtures";

const PDF = "application/pdf" as const;
const DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document" as const;
const limits: IngestionLimits = { maxBytes: 10 * 1024 * 1024, maxPages: 300, maxChunks: 2000 };

async function failureOf(p: Promise<unknown>): Promise<IngestionFailureCode> {
  try {
    await p;
  } catch (err) {
    if (err instanceof IngestionError) return err.code;
    throw err;
  }
  throw new Error("expected an IngestionError");
}

/** Wraps long text into ~90-character lines for drawing onto a PDF page. */
function wrap(text: string, width = 90): string[] {
  const out: string[] = [];
  let line = "";
  for (const word of text.split(" ")) {
    if ((line + " " + word).trim().length > width) {
      out.push(line.trim());
      line = word;
    } else {
      line += " " + word;
    }
  }
  if (line.trim()) out.push(line.trim());
  return out;
}

describe("failure messages", () => {
  it("are short, fixed and contain no placeholders", () => {
    for (const message of Object.values(INGESTION_FAILURES)) {
      expect(message.length).toBeLessThanOrEqual(300);
      expect(message).not.toMatch(/[{}$<>]/);
    }
  });
});

describe("PDF ingestion", () => {
  it("extracts a synthetic handbook into chunks with pages and sections", async () => {
    const pages = [
      [{ text: "Leave Policy", size: 18 }, ...wrap(policySentences(25, "annual leave"))],
      [{ text: "Working Hours", size: 18 }, ...wrap(policySentences(25, "working hours"))],
      [{ text: "Code of Conduct", size: 18 }, ...wrap(policySentences(25, "conduct"))],
    ];
    const buf = await makePdf(pages);
    const result = await processDocument(buf, PDF, limits);
    expect(result.pageCount).toBe(3);
    expect(result.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(result.chunks.length).toBeGreaterThanOrEqual(2);
    const sections = new Set(result.chunks.map((c) => c.sectionTitle));
    expect(sections.has("Leave Policy")).toBe(true);
    const conduct = result.chunks.find((c) => c.text.includes("conduct policy"));
    expect(conduct?.pageNumber).toBeGreaterThanOrEqual(2);
    for (const c of result.chunks) expect(c.tokenCount).toBeLessThanOrEqual(800);
  });

  it("rejects an encrypted PDF", async () => {
    expect(await failureOf(processDocument(await makeEncryptedPdf(), PDF, limits))).toBe("encrypted");
  });

  it("rejects a corrupt PDF", async () => {
    const buf = Buffer.from("%PDF-1.7\n this is not really a pdf \n%%EOF");
    expect(await failureOf(processDocument(buf, PDF, limits))).toBe("corrupt");
  });

  it("rejects a scanned (image-only) PDF as having no text", async () => {
    expect(await failureOf(processDocument(await makeImageOnlyPdf(), PDF, limits))).toBe("no_text");
  });

  it("rejects more pages than the limit", async () => {
    const buf = await makePdf([["One"], ["Two"], ["Three"]]);
    expect(await failureOf(processDocument(buf, PDF, { ...limits, maxPages: 2 }))).toBe("too_many_pages");
  });

  it("rejects a file over the size limit", async () => {
    const buf = await makePdf([["Small but over a tiny limit."]]);
    expect(await failureOf(processDocument(buf, PDF, { ...limits, maxBytes: 100 }))).toBe("file_too_large");
  });

  it("rejects a document containing a South African ID number", async () => {
    const buf = await makePdf([["Employee records", `Synthetic person ID ${makeSaIdNumber()} on file.`]]);
    expect(await failureOf(processDocument(buf, PDF, limits))).toBe("sensitive_id_numbers");
  });

  it("rejects too many chunks", async () => {
    const pages = Array.from({ length: 6 }, (_, i) => wrap(policySentences(40, `topic ${i}`)));
    const buf = await makePdf(pages);
    expect(await failureOf(processDocument(buf, PDF, { ...limits, maxChunks: 1 }))).toBe("too_many_chunks");
  });

  describe("worker timeout (security review L2)", () => {
    const longPdf = () =>
      makePdf(
        Array.from({ length: 150 }, (_, i) => [`Page ${i + 1}`, ...wrap(policySentences(6, `topic ${i}`))]),
      );

    it("doesn't start parsing once the timeout has fired", async () => {
      const ac = new AbortController();
      ac.abort();
      expect(await failureOf(processDocument(await longPdf(), PDF, { ...limits, signal: ac.signal }))).toBe(
        "timeout",
      );
    });

    it("stops parsing when the timeout fires mid-document (control: the same file parses without it)", async () => {
      const buf = await longPdf();
      expect((await processDocument(buf, PDF, limits)).pageCount).toBe(150);

      const ac = new AbortController();
      const parsing = processDocument(buf, PDF, { ...limits, signal: ac.signal });
      setImmediate(() => ac.abort());
      expect(await failureOf(parsing)).toBe("timeout");
    });
  });
});

describe("file signature checks", () => {
  it("sniffs PDF, ZIP, compound files and unknown bytes", async () => {
    expect(sniff(await makePdf([["x"]]))).toBe("pdf");
    expect(sniff(await makeDocx([{ text: "x" }]))).toBe("zip");
    expect(sniff(makeEncryptedOfficeFile())).toBe("cfb");
    expect(sniff(Buffer.from("MZ\x90\x00 executable"))).toBe("unknown");
  });

  it("a DOCX declared as PDF is a type mismatch", async () => {
    const buf = await makeDocx([{ text: policySentences(3) }]);
    expect(await failureOf(processDocument(buf, PDF, limits))).toBe("type_mismatch");
  });

  it("a PDF declared as DOCX is a type mismatch", async () => {
    const buf = await makePdf([[policySentences(1)]]);
    expect(await failureOf(processDocument(buf, DOCX, limits))).toBe("type_mismatch");
  });

  it("an executable renamed to .pdf or .docx is a type mismatch", async () => {
    const exe = Buffer.concat([Buffer.from("MZ"), Buffer.alloc(200, 1)]);
    expect(await failureOf(processDocument(exe, PDF, limits))).toBe("type_mismatch");
    expect(await failureOf(processDocument(exe, DOCX, limits))).toBe("type_mismatch");
  });

  it("an empty file is corrupt", async () => {
    expect(await failureOf(processDocument(Buffer.alloc(0), PDF, limits))).toBe("corrupt");
  });
});

describe("DOCX ingestion", () => {
  it("extracts headings as sections and paragraphs as text", async () => {
    const buf = await makeDocx([
      { heading: "Leave policy" },
      { text: policySentences(4) },
      { heading: "Overtime" },
      { text: policySentences(3, "overtime") },
    ]);
    const result = await processDocument(buf, DOCX, limits);
    expect(result.pageCount).toBeNull();
    expect(result.chunks).toHaveLength(1);
    expect(result.chunks[0]!.sectionTitle).toBe("Leave policy");
    expect(result.chunks[0]!.text).toContain("Overtime");
    expect(result.chunks[0]!.pageNumber).toBeNull();
  });

  it("rejects a renamed macro-enabled document (.docm content type)", async () => {
    const buf = await makeDocx([{ text: policySentences(3) }], { macroContentType: true });
    expect(await failureOf(processDocument(buf, DOCX, limits))).toBe("macro_enabled");
  });

  it("rejects a package carrying a VBA project", async () => {
    const buf = await makeDocx([{ text: policySentences(3) }], {
      extraFiles: { "word/vbaProject.bin": Buffer.from("fake macro") },
    });
    expect(await failureOf(processDocument(buf, DOCX, limits))).toBe("macro_enabled");
  });

  it("rejects a ZIP that is not a Word document", async () => {
    const buf = await makeDocx([], { omitDocument: true });
    expect(await failureOf(processDocument(buf, DOCX, limits))).toBe("type_mismatch");
  });

  it("rejects an encrypted (password-protected) Word file", async () => {
    expect(await failureOf(processDocument(makeEncryptedOfficeFile(), DOCX, limits))).toBe("encrypted");
  });

  it("rejects a legacy .doc renamed to .docx", async () => {
    const doc = Buffer.concat([
      Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]),
      Buffer.alloc(1024),
    ]);
    expect(await failureOf(processDocument(doc, DOCX, limits))).toBe("type_mismatch");
  });

  it("rejects a highly compressed entry (zip bomb by ratio)", async () => {
    const buf = await makeDocx([{ text: policySentences(3) }], {
      extraFiles: { "word/media/padding.bin": Buffer.alloc(3 * 1024 * 1024) },
    });
    expect(await failureOf(processDocument(buf, DOCX, limits))).toBe("zip_bomb");
  });

  it("rejects an entry that expands beyond what it declares (lying zip bomb)", async () => {
    const honest = await makeDocx([{ text: policySentences(3) }], {
      extraFiles: { "word/media/padding.bin": Buffer.alloc(500_000) },
    });
    const lying = patchZipDeclaredSize(honest, "word/media/padding.bin", 1000);
    expect(await failureOf(processDocument(lying, DOCX, limits))).toBe("zip_bomb");
  });

  it("rejects too many entries", async () => {
    const extraFiles: Record<string, string> = {};
    for (let i = 0; i < 30; i++) extraFiles[`word/media/f${i}.txt`] = "x";
    const buf = await makeDocx([{ text: "x" }], { extraFiles });
    expect(() =>
      inspectZip(buf, [], { maxEntries: 10, maxTotalUncompressedBytes: 1e9, maxRatio: 100 }),
    ).toThrowError(expect.objectContaining({ code: "zip_bomb" }));
  });

  it("rejects truncated ZIP data as corrupt", async () => {
    const buf = await makeDocx([{ text: policySentences(3) }]);
    expect(await failureOf(processDocument(buf.subarray(0, buf.length - 30), DOCX, limits))).toBe("corrupt");
  });

  it("rejects a Word file containing a South African ID number", async () => {
    const buf = await makeDocx([{ text: `Synthetic ID ${makeSaIdNumber()} for testing.` }]);
    expect(await failureOf(processDocument(buf, DOCX, limits))).toBe("sensitive_id_numbers");
  });
});

describe("DOCX HTML handling", () => {
  it("strips inline markup and decodes entities; scripts are just text", () => {
    const blocks = htmlToBlocks(
      `<h1>Leave &amp; absence</h1><p>Use <strong>form&nbsp;A</strong>.<br/>Next</p><table><tr><td><p>Cell</p></td></tr></table><p>&lt;script&gt;alert(1)&lt;/script&gt;</p>`,
    );
    expect(blocks).toEqual([
      { kind: "heading", text: "Leave & absence", page: null },
      { kind: "paragraph", text: "Use form A . Next", page: null },
      { kind: "paragraph", text: "Cell", page: null },
      { kind: "paragraph", text: "<script>alert(1)</script>", page: null },
    ]);
  });

  it("decodes numeric entities and ignores invalid ones", () => {
    expect(decodeEntities("&#65;&#x42;&#0;&unknown;")).toBe("AB&unknown;");
  });
});
