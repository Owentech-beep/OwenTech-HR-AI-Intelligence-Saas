import { doc, testFile } from "../test/documents";
import {
  fileProblem,
  formatBytes,
  groupDocuments,
  mimeTypeForFileName,
  summarise,
  titleFromFileName,
} from "./knowledge";

const DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

describe("mimeTypeForFileName", () => {
  it("maps .pdf and .docx (any case) and nothing else", () => {
    expect(mimeTypeForFileName("Policy.PDF")).toBe("application/pdf");
    expect(mimeTypeForFileName("handbook.docx")).toBe(DOCX);
    expect(mimeTypeForFileName("macro.docm")).toBeNull();
    expect(mimeTypeForFileName("old.doc")).toBeNull();
    expect(mimeTypeForFileName("pdf")).toBeNull();
    expect(mimeTypeForFileName(".pdf")).toBeNull();
  });
});

describe("fileProblem", () => {
  it("accepts a normal PDF or DOCX", () => {
    expect(fileProblem(testFile("leave.pdf"))).toBeNull();
    expect(fileProblem(testFile("handbook.docx"))).toBeNull();
  });

  it("explains macro-enabled Word files specifically", () => {
    expect(fileProblem(testFile("handbook.docm"))).toMatch(/Macro-enabled/);
  });

  it("rejects other types, empty files and files over the limit", () => {
    expect(fileProblem(testFile("photo.png"))).toMatch(/Only PDF and Word/);
    expect(fileProblem(testFile("empty.pdf", 0))).toMatch(/empty/);
    expect(fileProblem(testFile("big.pdf", 11 * 1024 * 1024))).toMatch(/at most 10 MB/);
  });
});

describe("titleFromFileName", () => {
  it("turns a file name into a readable title", () => {
    expect(titleFromFileName("leave-policy_2026.pdf")).toBe("Leave policy 2026");
  });
});

describe("formatBytes", () => {
  it("uses B, KB and MB", () => {
    expect(formatBytes(500)).toBe("500 B");
    expect(formatBytes(250_000)).toBe("244 KB");
    expect(formatBytes(2.5 * 1024 * 1024)).toBe("2.5 MB");
    expect(formatBytes(12 * 1024 * 1024)).toBe("12 MB");
  });
});

describe("groupDocuments", () => {
  it("shows one entry per document with its newest version and the version in use", () => {
    const v1 = doc({ title: "Handbook", version: 1, status: "active", updatedAt: "2026-12-01T00:00:00Z" });
    const v2 = doc({
      groupId: v1.groupId,
      title: "Handbook",
      version: 2,
      status: "failed",
      failureReason: "The file is damaged or could not be read.",
      updatedAt: "2026-12-03T00:00:00Z",
    });
    const other = doc({ title: "Leave", updatedAt: "2026-12-02T00:00:00Z" });

    const groups = groupDocuments([v1, other, v2]);

    expect(groups.map((g) => g.latest.title)).toEqual(["Handbook", "Leave"]);
    expect(groups[0]?.latest.version).toBe(2);
    expect(groups[0]?.live?.version).toBe(1);
    expect(groups[0]?.versions).toHaveLength(2);
  });
});

describe("summarise", () => {
  it("counts documents in use, in progress and needing attention, and live sections", () => {
    const groups = groupDocuments([
      doc({ status: "active", chunkCount: 10 }),
      doc({ status: "processing", chunkCount: 0 }),
      doc({ status: "failed", chunkCount: 0 }),
      doc({ status: "archived", chunkCount: 0 }),
    ]);
    expect(summarise(groups)).toEqual({ live: 1, inProgress: 1, needsAttention: 1, sections: 10 });
  });
});
