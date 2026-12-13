import type { KnowledgeMimeType, SignedUpload } from "@owentech/shared";
import { getSupabase } from "./supabase";

/** Waits before each retry (ms). Two retries cover a brief network or DNS blip, or a one-off storage 5xx. */
export const UPLOAD_RETRY_DELAYS_MS = [1000, 3000] as const;

/** HTTP status of a storage error, if it has one (a network failure has none). */
function statusOf(error: unknown): number | undefined {
  const status = (error as { status?: unknown } | null)?.status;
  return typeof status === "number" ? status : undefined;
}

/**
 * Worth retrying: no HTTP answer at all (offline, DNS, connection reset), a server-side failure (5xx), a
 * timeout or a rate limit. Anything else (bad or expired token, wrong type, too large) fails the same way
 * every time, so it is reported straight away.
 */
export function isTransientUploadError(error: unknown): boolean {
  const status = statusOf(error);
  return status === undefined || status >= 500 || status === 408 || status === 429;
}

/**
 * A retry can find the file already stored: the earlier attempt reached storage but its answer was lost.
 * The path is single-use (upsert is off), so storage answers "already exists". That counts as uploaded: the
 * API's ingest step checks the stored object's size and type before anything is processed.
 */
function isAlreadyStored(error: unknown): boolean {
  // Supabase answers HTTP 400 with statusCode "409" and code "KeyAlreadyExists" (checked against dev storage).
  const e = error as { status?: unknown; statusCode?: unknown; code?: unknown } | null;
  return (
    e?.statusCode === "409" ||
    e?.status === 409 ||
    e?.code === "KeyAlreadyExists" ||
    e?.code === "ResourceAlreadyExists"
  );
}

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Sends the file straight to private storage using the one-time upload target the API signed. The browser
 * never chooses the bucket or path (both come from the API) and holds no storage key: the token is valid for
 * this single path only, and the bucket itself enforces the size limit and the PDF/DOCX type allowlist.
 * Temporary failures are retried (see UPLOAD_RETRY_DELAYS_MS) before the person is asked to try again.
 */
export async function uploadToSignedTarget(
  upload: SignedUpload,
  file: File,
  mimeType: KnowledgeMimeType,
  sleep: (ms: number) => Promise<void> = defaultSleep,
): Promise<void> {
  const supabase = getSupabase();
  if (!supabase) throw new Error("File storage isn’t configured in this build.");
  // Re-wrap so the declared type is what the API was told, whatever the browser guessed from the file.
  const body = new Blob([file], { type: mimeType });

  for (let attempt = 0; ; attempt++) {
    let error: unknown;
    try {
      ({ error } = await supabase.storage
        .from(upload.bucket)
        .uploadToSignedUrl(upload.path, upload.token, body, { contentType: mimeType, upsert: false }));
    } catch (err) {
      error = err;
    }
    if (!error) return;
    if (attempt > 0 && isAlreadyStored(error)) return;

    // The person sees a plain message; in development the storage service's own reason goes to the console
    // so a failed upload can be diagnosed (it contains no token or file content).
    if (import.meta.env.DEV) {
      console.error(`[upload] storage rejected the upload (attempt ${attempt + 1}):`, error);
    }
    const delay = UPLOAD_RETRY_DELAYS_MS[attempt];
    if (delay === undefined || !isTransientUploadError(error)) {
      throw new Error("The upload didn’t finish.", { cause: error });
    }
    await sleep(delay);
  }
}
