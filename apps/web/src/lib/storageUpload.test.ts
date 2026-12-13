import { vi, type Mock } from "vitest";
import { SIGNED_UPLOAD, testFile } from "../test/documents";
import { isTransientUploadError, uploadToSignedTarget, UPLOAD_RETRY_DELAYS_MS } from "./storageUpload";

const uploadToSignedUrl = vi.fn();
const from = vi.fn(() => ({ uploadToSignedUrl }));
vi.mock("./supabase", () => ({ getSupabase: () => ({ storage: { from } }) }));

/** Shapes of the errors the Supabase storage client returns. */
const apiError = (status: number, message = "error", code?: string) =>
  Object.assign(new Error(message), { status, statusCode: String(status), code });
const networkError = () => Object.assign(new Error("Failed to fetch"), { status: undefined });
/** Exactly what Supabase storage returns when the single-use path already holds the file. */
const alreadyExists = () =>
  Object.assign(new Error("The resource already exists"), {
    status: 400,
    statusCode: "409",
    code: "KeyAlreadyExists",
  });

const PDF = "application/pdf" as const;

describe("uploadToSignedTarget", () => {
  let sleep: Mock<(ms: number) => Promise<void>>;

  beforeEach(() => {
    uploadToSignedUrl.mockReset();
    from.mockClear();
    sleep = vi.fn<(ms: number) => Promise<void>>().mockResolvedValue(undefined);
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  it("uploads once to the API-signed bucket and path, never upserting", async () => {
    uploadToSignedUrl.mockResolvedValue({ data: {}, error: null });

    await uploadToSignedTarget(SIGNED_UPLOAD, testFile("h.pdf"), PDF, sleep);

    expect(from).toHaveBeenCalledWith(SIGNED_UPLOAD.bucket);
    expect(uploadToSignedUrl).toHaveBeenCalledTimes(1);
    const [path, token, body, options] = uploadToSignedUrl.mock.calls[0]!;
    expect(path).toBe(SIGNED_UPLOAD.path);
    expect(token).toBe(SIGNED_UPLOAD.token);
    expect((body as Blob).type).toBe(PDF);
    expect(options).toEqual({ contentType: PDF, upsert: false });
    expect(sleep).not.toHaveBeenCalled();
  });

  it("retries after a storage 5xx and succeeds", async () => {
    uploadToSignedUrl
      .mockResolvedValueOnce({ data: null, error: apiError(500, "Internal Server Error") })
      .mockResolvedValueOnce({ data: {}, error: null });

    await uploadToSignedTarget(SIGNED_UPLOAD, testFile("h.pdf"), PDF, sleep);

    expect(uploadToSignedUrl).toHaveBeenCalledTimes(2);
    expect(sleep).toHaveBeenCalledWith(UPLOAD_RETRY_DELAYS_MS[0]);
  });

  it("retries when the request never got an answer (thrown or returned network error)", async () => {
    uploadToSignedUrl
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockResolvedValueOnce({ data: null, error: networkError() })
      .mockResolvedValueOnce({ data: {}, error: null });

    await uploadToSignedTarget(SIGNED_UPLOAD, testFile("h.pdf"), PDF, sleep);

    expect(uploadToSignedUrl).toHaveBeenCalledTimes(3);
    expect(sleep.mock.calls.map(([ms]) => ms)).toEqual([...UPLOAD_RETRY_DELAYS_MS]);
  });

  it("gives up after the last retry with the plain message and keeps the cause", async () => {
    const last = apiError(503, "Service Unavailable");
    uploadToSignedUrl.mockResolvedValue({ data: null, error: last });

    const err = await uploadToSignedTarget(SIGNED_UPLOAD, testFile("h.pdf"), PDF, sleep).catch(
      (e: unknown) => e,
    );

    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toBe("The upload didn’t finish.");
    expect((err as Error).cause).toBe(last);
    expect(uploadToSignedUrl).toHaveBeenCalledTimes(UPLOAD_RETRY_DELAYS_MS.length + 1);
  });

  it("does not retry errors that would fail the same way again", async () => {
    uploadToSignedUrl.mockResolvedValue({ data: null, error: apiError(400, "invalid signature") });

    await expect(uploadToSignedTarget(SIGNED_UPLOAD, testFile("h.pdf"), PDF, sleep)).rejects.toThrow(
      "The upload didn’t finish.",
    );
    expect(uploadToSignedUrl).toHaveBeenCalledTimes(1);
    expect(sleep).not.toHaveBeenCalled();
  });

  it("treats 'already exists' on a retry as uploaded (the first attempt landed but its answer was lost)", async () => {
    uploadToSignedUrl
      .mockResolvedValueOnce({ data: null, error: networkError() })
      .mockResolvedValueOnce({ data: null, error: alreadyExists() });

    await expect(uploadToSignedTarget(SIGNED_UPLOAD, testFile("h.pdf"), PDF, sleep)).resolves.toBeUndefined();
    expect(uploadToSignedUrl).toHaveBeenCalledTimes(2);
  });

  it("does not treat 'already exists' on the first attempt as success", async () => {
    uploadToSignedUrl.mockResolvedValue({ data: null, error: alreadyExists() });

    await expect(uploadToSignedTarget(SIGNED_UPLOAD, testFile("h.pdf"), PDF, sleep)).rejects.toThrow();
    expect(uploadToSignedUrl).toHaveBeenCalledTimes(1);
  });
});

describe("isTransientUploadError", () => {
  it.each([
    [networkError(), true],
    [new TypeError("Failed to fetch"), true],
    [apiError(500), true],
    [apiError(502), true],
    [apiError(408), true],
    [apiError(429), true],
    [apiError(400), false],
    [apiError(403), false],
    [apiError(413), false],
    [apiError(415), false],
  ])("%o → %s", (error, expected) => {
    expect(isTransientUploadError(error)).toBe(expected);
  });
});
