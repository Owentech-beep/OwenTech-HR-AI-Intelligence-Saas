import { ErrorCode, type DocumentCategory, type KnowledgeDocument } from "@owentech/shared";
import {
  ApiError,
  createDocument,
  createDocumentVersion,
  requestIngest,
  type ApiRequestOptions,
} from "./api";
import { mimeTypeForFileName } from "./knowledge";
import { uploadToSignedTarget } from "./storageUpload";

/** Where an upload has got to, for the progress line. */
export type UploadStep = "preparing" | "uploading" | "queueing";

export const UPLOAD_STEP_LABEL: Record<UploadStep, string> = {
  preparing: "Preparing upload…",
  uploading: "Uploading file…",
  queueing: "Queuing for processing…",
};

export interface NewDocumentInput {
  kind: "new";
  title: string;
  category: DocumentCategory;
  effectiveFrom: string | null;
  effectiveTo: string | null;
}

export interface NewVersionInput {
  kind: "version";
  documentId: string;
}

/** A failed upload with a message that is safe and useful to show the person uploading. */
export class UploadFlowError extends Error {
  constructor(message: string, cause?: unknown) {
    super(message, { cause });
    this.name = "UploadFlowError";
  }
}

/** API messages for these codes are written for people (see apps/api service.ts); others get a generic line. */
const SHOW_API_MESSAGE = new Set<string>([
  ErrorCode.CONFLICT,
  ErrorCode.PAYLOAD_TOO_LARGE,
  ErrorCode.SERVICE_UNAVAILABLE,
  ErrorCode.RATE_LIMITED,
  ErrorCode.COMPANY_SUSPENDED,
  ErrorCode.COMPANY_SELECTION_REQUIRED,
]);

export function uploadErrorMessage(err: unknown): string {
  if (err instanceof UploadFlowError) return err.message;
  if (err instanceof ApiError) {
    if (err.code === ErrorCode.UNAUTHENTICATED) return "Your session has ended. Sign in again and retry.";
    if (err.code === ErrorCode.FORBIDDEN) {
      return "Only company admins and HR managers can upload documents.";
    }
    if (err.code === ErrorCode.VALIDATION_FAILED)
      return "Some details weren’t accepted. Check them and try again.";
    if (err.code === ErrorCode.RESOURCE_NOT_FOUND) return "This document no longer exists. Refresh the page.";
    if (err.code && SHOW_API_MESSAGE.has(err.code)) return err.message;
    return err.requestId
      ? `Something went wrong. Try again; if it keeps happening, quote reference ${err.requestId}.`
      : "Something went wrong. Try again.";
  }
  return "Something went wrong. Check your connection and try again.";
}

/**
 * 1. Ask the API for a document row and a one-time upload target (the server picks the path).
 * 2. Upload the file straight to private storage.
 * 3. Tell the API the upload finished; it checks the stored file and queues processing.
 * The worker then validates and extracts the text; the page polls for the result.
 */
export async function uploadDocument(
  file: File,
  input: NewDocumentInput | NewVersionInput,
  options: ApiRequestOptions,
  onStep: (step: UploadStep) => void = () => {},
): Promise<KnowledgeDocument> {
  const mimeType = mimeTypeForFileName(file.name);
  if (!mimeType) throw new UploadFlowError("Only PDF and Word (.docx) files are supported.");
  const fileFields = { fileName: file.name, mimeType, sizeBytes: file.size };

  onStep("preparing");
  const { document, upload } =
    input.kind === "new"
      ? await createDocument(
          {
            title: input.title,
            category: input.category,
            ...fileFields,
            effectiveFrom: input.effectiveFrom,
            effectiveTo: input.effectiveTo,
          },
          options,
        )
      : await createDocumentVersion(input.documentId, fileFields, options);

  onStep("uploading");
  try {
    await uploadToSignedTarget(upload, file, mimeType);
  } catch (err) {
    throw new UploadFlowError(
      "The file didn’t finish uploading. Check your connection, then use “Replace file” to try again.",
      err,
    );
  }

  onStep("queueing");
  return requestIngest(document.id, options);
}
