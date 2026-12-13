import { vi } from "vitest";
import { ErrorCode } from "@owentech/shared";
import { jsonResponse } from "../test/renderWithAuth";
import { SIGNED_UPLOAD, doc, testFile } from "../test/documents";
import { ApiError } from "./api";
import { uploadDocument, uploadErrorMessage } from "./uploadFlow";
import { uploadToSignedTarget } from "./storageUpload";

vi.mock("./storageUpload", () => ({ uploadToSignedTarget: vi.fn() }));
const upload = vi.mocked(uploadToSignedTarget);

function calls(fetchMock: ReturnType<typeof vi.fn>) {
  return fetchMock.mock.calls.map(([url, init]) => ({
    url: String(url),
    method: (init as RequestInit).method,
    body: (init as RequestInit).body ? JSON.parse(String((init as RequestInit).body)) : undefined,
  }));
}

describe("uploadDocument", () => {
  beforeEach(() => {
    window.localStorage.clear();
    upload.mockReset();
  });

  it("creates the document, uploads to the signed target, then requests processing", async () => {
    const created = doc({ status: "uploading" });
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ document: created, upload: SIGNED_UPLOAD }, 201))
      .mockResolvedValueOnce(jsonResponse({ ...created, status: "queued" }, 202));
    vi.stubGlobal("fetch", fetchMock);
    upload.mockResolvedValue(undefined);
    const steps: string[] = [];
    const file = testFile("handbook.docx", 4096, "");

    const result = await uploadDocument(
      file,
      {
        kind: "new",
        title: "Handbook",
        category: "employee_handbook",
        effectiveFrom: null,
        effectiveTo: null,
      },
      { accessToken: "tok" },
      (s) => steps.push(s),
    );

    expect(result.status).toBe("queued");
    expect(steps).toEqual(["preparing", "uploading", "queueing"]);
    const [create, ingest] = calls(fetchMock);
    expect(create?.url).toMatch(/\/api\/v1\/knowledge\/documents$/);
    // Only display/declared fields: never a company id or a storage path.
    expect(create?.body).toEqual({
      title: "Handbook",
      category: "employee_handbook",
      fileName: "handbook.docx",
      mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      sizeBytes: 4096,
      effectiveFrom: null,
      effectiveTo: null,
    });
    expect(upload).toHaveBeenCalledWith(SIGNED_UPLOAD, file, expect.stringContaining("wordprocessingml"));
    expect(ingest).toMatchObject({ method: "POST", body: {} });
    expect(ingest?.url).toMatch(new RegExp(`/knowledge/documents/${created.id}/ingest$`));
  });

  it("starts a new version for an existing document", async () => {
    const existing = doc();
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        jsonResponse({ document: doc({ version: 2, status: "uploading" }), upload: SIGNED_UPLOAD }, 201),
      )
      .mockResolvedValueOnce(jsonResponse(doc({ version: 2, status: "queued" }), 202));
    vi.stubGlobal("fetch", fetchMock);
    upload.mockResolvedValue(undefined);

    await uploadDocument(
      testFile("leave-v2.pdf"),
      { kind: "version", documentId: existing.id },
      { accessToken: "t" },
    );

    const [create] = calls(fetchMock);
    expect(create?.url).toMatch(new RegExp(`/knowledge/documents/${existing.id}/versions$`));
    expect(create?.body).toEqual({ fileName: "leave-v2.pdf", mimeType: "application/pdf", sizeBytes: 2048 });
  });

  it("stops before processing when the upload fails, with a message saying how to retry", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        jsonResponse({ document: doc({ status: "uploading" }), upload: SIGNED_UPLOAD }, 201),
      );
    vi.stubGlobal("fetch", fetchMock);
    upload.mockRejectedValue(new Error("network"));

    const err = await uploadDocument(
      testFile("leave.pdf"),
      { kind: "new", title: "Leave", category: "leave_policy", effectiveFrom: null, effectiveTo: null },
      { accessToken: "t" },
    ).catch((e: unknown) => e);

    expect(uploadErrorMessage(err)).toMatch(/Replace file/);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("refuses an unsupported file before calling the API", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    await expect(
      uploadDocument(testFile("notes.txt"), { kind: "version", documentId: doc().id }, { accessToken: "t" }),
    ).rejects.toThrow(/Only PDF and Word/);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("uploadErrorMessage", () => {
  it("shows the API's own wording for conflicts and size limits, and hides it otherwise", () => {
    expect(uploadErrorMessage(new ApiError(409, ErrorCode.CONFLICT, "Still being processed.", "r1"))).toBe(
      "Still being processed.",
    );
    expect(uploadErrorMessage(new ApiError(413, ErrorCode.PAYLOAD_TOO_LARGE, "At most 10 MB.", "r1"))).toBe(
      "At most 10 MB.",
    );
    expect(uploadErrorMessage(new ApiError(500, ErrorCode.INTERNAL_ERROR, "stack trace", "req-9"))).toBe(
      "Something went wrong. Try again; if it keeps happening, quote reference req-9.",
    );
    expect(uploadErrorMessage(new ApiError(403, ErrorCode.FORBIDDEN, "x", null))).toMatch(
      /admins and HR managers/,
    );
  });
});
