import JSZip from "jszip";
import { PDFDocument, StandardFonts } from "pdf-lib";

/**
 * Generates small synthetic PDF and DOCX files for tests (no real company documents, no personal data).
 */

export interface PdfLineSpec {
  text: string;
  size?: number;
}

/** One entry per page; each page is a list of lines drawn top to bottom. */
export async function makePdf(pages: (string | PdfLineSpec)[][]): Promise<Buffer> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (const lines of pages) {
    const page = doc.addPage([595, 842]);
    let y = 800;
    for (const raw of lines) {
      const line = typeof raw === "string" ? { text: raw } : raw;
      const size = line.size ?? 11;
      if (line.text) page.drawText(line.text, { x: 50, y, size, font });
      y -= size * 1.4;
      if (y < 40) y = 800;
    }
  }
  // Classic xref table + trailer (no object streams) so tests can patch the trailer.
  return Buffer.from(await doc.save({ useObjectStreams: false }));
}

/** A PDF whose trailer declares standard encryption: pdf.js asks for a password it doesn't have. */
export async function makeEncryptedPdf(): Promise<Buffer> {
  const plain = (await makePdf([["Secret policy text that should never be read."]])).toString("latin1");
  const encrypt = `<< /Filter /Standard /V 1 /R 2 /O <${"11".repeat(32)}> /U <${"22".repeat(32)}> /P -4 >>`;
  const id = `[<${"33".repeat(16)}> <${"33".repeat(16)}>]`;
  const patched = plain.replace("trailer\n<<", `trailer\n<< /Encrypt ${encrypt} /ID ${id}`);
  if (patched === plain) throw new Error("fixture: trailer not found");
  return Buffer.from(patched, "latin1");
}

/** A PDF page with only a drawn rectangle: what a scanned image-only document looks like to a text extractor. */
export async function makeImageOnlyPdf(): Promise<Buffer> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([595, 842]);
  page.drawRectangle({ x: 50, y: 50, width: 400, height: 600 });
  return Buffer.from(await doc.save());
}

export type DocxBlock = { heading: string } | { text: string };

const MAIN_TYPE = "application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml";
const MACRO_TYPE = "application/vnd.ms-word.document.macroEnabled.main+xml";

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

export interface DocxOptions {
  /** Declare the macro-enabled main part (a renamed .docm). */
  macroContentType?: boolean;
  /** Extra package parts, e.g. { "word/vbaProject.bin": Buffer }. */
  extraFiles?: Record<string, Buffer | string>;
  /** Leave word/document.xml out entirely. */
  omitDocument?: boolean;
}

export async function makeDocx(blocks: DocxBlock[], opts: DocxOptions = {}): Promise<Buffer> {
  const zip = new JSZip();
  zip.file(
    "[Content_Types].xml",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Override PartName="/word/document.xml" ContentType="${opts.macroContentType ? MACRO_TYPE : MAIN_TYPE}"/>
<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>
</Types>`,
  );
  zip.file(
    "_rels/.rels",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`,
  );
  zip.file(
    "word/_rels/document.xml.rels",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`,
  );
  zip.file(
    "word/styles.xml",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
<w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/></w:style>
</w:styles>`,
  );
  if (!opts.omitDocument) {
    const body = blocks
      .map((b) =>
        "heading" in b
          ? `<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>${esc(b.heading)}</w:t></w:r></w:p>`
          : `<w:p><w:r><w:t xml:space="preserve">${esc(b.text)}</w:t></w:r></w:p>`,
      )
      .join("");
    zip.file(
      "word/document.xml",
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`,
    );
  }
  for (const [name, content] of Object.entries(opts.extraFiles ?? {})) zip.file(name, content);
  return zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
}

/**
 * Rewrites the central-directory "uncompressed size" of one entry, simulating a ZIP that lies about how much
 * it will expand (a classic zip-bomb trick).
 */
export function patchZipDeclaredSize(buf: Buffer, entryName: string, declaredSize: number): Buffer {
  const out = Buffer.from(buf);
  const name = Buffer.from(entryName, "utf8");
  for (let p = 0; p < out.length - 46; p++) {
    if (out.readUInt32LE(p) !== 0x02014b50) continue;
    const nameLen = out.readUInt16LE(p + 28);
    if (out.subarray(p + 46, p + 46 + nameLen).equals(name)) {
      out.writeUInt32LE(declaredSize, p + 24);
      return out;
    }
  }
  throw new Error(`fixture: entry ${entryName} not found`);
}

/** A minimal OLE compound-file header followed by an "EncryptionInfo" stream name: an encrypted .docx. */
export function makeEncryptedOfficeFile(): Buffer {
  const header = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
  return Buffer.concat([
    header,
    Buffer.alloc(504),
    Buffer.from("EncryptionInfo", "utf16le"),
    Buffer.alloc(512),
  ]);
}

/** Builds a Luhn-valid South African ID number for a synthetic birth date (test data only). */
export function makeSaIdNumber(yymmdd = "900215", seq = "4800", citizenship = "0"): string {
  const base = `${yymmdd}${seq}${citizenship}8`;
  for (let check = 0; check <= 9; check++) {
    const candidate = `${base}${check}`;
    let sum = 0;
    for (let i = 0; i < candidate.length; i++) {
      let d = Number(candidate[candidate.length - 1 - i]);
      if (i % 2 === 1) {
        d *= 2;
        if (d > 9) d -= 9;
      }
      sum += d;
    }
    if (sum % 10 === 0) return candidate;
  }
  throw new Error("unreachable");
}

/** Synthetic policy prose: `n` distinct sentences (no real company content). */
export function policySentences(n: number, topic = "annual leave"): string {
  return Array.from(
    { length: n },
    (_, i) =>
      `Rule ${i + 1} of the ${topic} policy explains how employees request and record time away from work.`,
  ).join(" ");
}
