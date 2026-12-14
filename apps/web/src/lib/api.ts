import {
  API_V1,
  COMPANY_SELECTION_HEADER,
  errorEnvelopeSchema,
  acceptInvitationResponseSchema,
  documentUploadResponseSchema,
  healthLiveSchema,
  knowledgeDocumentSchema,
  knowledgeSearchResponseSchema,
  listDocumentsResponseSchema,
  invitationPreviewSchema,
  meResponseSchema,
  publicPlansResponseSchema,
  type AcceptInvitationResponse,
  type CreateDocumentRequest,
  type CreateDocumentVersionRequest,
  type DocumentUploadResponse,
  type ErrorCode,
  type HealthLive,
  type InvitationPreview,
  type KnowledgeDocument,
  type KnowledgeSearchRequest,
  type KnowledgeSearchResponse,
  type ListDocumentsResponse,
  type MeResponse,
  type PublicPlansResponse,
} from "@owentech/shared";
import { getSelectedCompanyId } from "./companySelection";

/** Public API base URL (VITE_ values are bundled into the browser — never put secrets here). */
export const API_URL = import.meta.env.VITE_API_URL ?? "http://localhost:3000";

export async function fetchHealth(signal?: AbortSignal): Promise<HealthLive> {
  const res = await fetch(`${API_URL}${API_V1}/health/live`, { signal });
  if (!res.ok) throw new Error(`API responded with ${res.status}`);
  return healthLiveSchema.parse(await res.json());
}

/** Public price list (no sign-in needed). Prices are decimal strings in rand, exactly as stored. */
export async function fetchPublicPlans(signal?: AbortSignal): Promise<PublicPlansResponse> {
  const res = await fetch(`${API_URL}${API_V1}/plans`, { signal });
  if (!res.ok) throw new Error(`API responded with ${res.status}`);
  return publicPlansResponseSchema.parse(await res.json());
}

/** An API failure. `code` comes from the shared error envelope, or is null if the body wasn't one. */
export class ApiError extends Error {
  readonly status: number;
  readonly code: ErrorCode | null;
  readonly requestId: string | null;

  constructor(status: number, code: ErrorCode | null, message: string, requestId: string | null) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.requestId = requestId;
  }
}

export interface ApiRequestOptions {
  accessToken: string;
  /** Defaults to the stored company selection. Pass null to send no selection. */
  companyId?: string | null;
  signal?: AbortSignal;
}

/** Any shared Zod schema (structural, so the web app doesn't depend on zod directly). */
interface ResponseSchema<T> {
  safeParse(data: unknown): { success: true; data: T } | { success: false };
}

/** Typed GET against /api/v1. Validates success bodies with the shared schema and parses the error envelope. */
export function apiGet<T>(path: string, schema: ResponseSchema<T>, options: ApiRequestOptions): Promise<T> {
  return apiRequest("GET", path, schema, options);
}

/** Typed POST with a JSON body. */
export function apiPost<T>(
  path: string,
  body: unknown,
  schema: ResponseSchema<T>,
  options: ApiRequestOptions,
): Promise<T> {
  return apiRequest("POST", path, schema, options, body);
}

/** Typed PATCH with a JSON body. */
export function apiPatch<T>(
  path: string,
  body: unknown,
  schema: ResponseSchema<T>,
  options: ApiRequestOptions,
): Promise<T> {
  return apiRequest("PATCH", path, schema, options, body);
}

/** PUT with a JSON body that expects an empty (204) success response. */
export async function apiPutNoContent(
  path: string,
  body: unknown,
  options: ApiRequestOptions,
): Promise<void> {
  await apiRequest("PUT", path, null, options, body);
}

/** POST that expects an empty (204) success response. */
export async function apiPostNoContent(
  path: string,
  body: unknown,
  options: ApiRequestOptions,
): Promise<void> {
  await apiRequest("POST", path, null, options, body);
}

/** Typed DELETE that expects an empty (204) success response. */
export async function apiDelete(path: string, options: ApiRequestOptions): Promise<void> {
  await apiRequest("DELETE", path, null, options);
}

async function apiRequest<T>(
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE",
  path: string,
  schema: ResponseSchema<T> | null,
  { accessToken, companyId = getSelectedCompanyId(), signal }: ApiRequestOptions,
  requestBody?: unknown,
): Promise<T> {
  const headers: Record<string, string> = {
    Accept: "application/json",
    Authorization: `Bearer ${accessToken}`,
  };
  if (companyId) headers[COMPANY_SELECTION_HEADER] = companyId;
  if (requestBody !== undefined) headers["Content-Type"] = "application/json";

  const res = await fetch(`${API_URL}${API_V1}${path}`, {
    method,
    headers,
    signal,
    body: requestBody === undefined ? undefined : JSON.stringify(requestBody),
  });
  const body: unknown = await res.json().catch(() => null);

  if (!res.ok) {
    const envelope = errorEnvelopeSchema.safeParse(body);
    if (envelope.success) {
      const { code, message, requestId } = envelope.data.error;
      throw new ApiError(res.status, code, message, requestId);
    }
    throw new ApiError(res.status, null, `API responded with ${res.status}`, null);
  }

  if (schema === null) return undefined as T;
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    throw new ApiError(res.status, null, "The API response did not match the expected format.", null);
  }
  return parsed.data;
}

export function fetchMe(options: ApiRequestOptions): Promise<MeResponse> {
  return apiGet("/me", meResponseSchema, options);
}

/** What the invitation is for and its state. Identity level: never sends a company selection. */
export function fetchInvitationPreview(
  invitationId: string,
  options: Omit<ApiRequestOptions, "companyId">,
): Promise<InvitationPreview> {
  return apiGet(`/invitations/${encodeURIComponent(invitationId)}`, invitationPreviewSchema, {
    ...options,
    companyId: null,
  });
}

/** Accept by id only: the role and company come from the invitation on the server. */
export function acceptInvitation(
  invitationId: string,
  options: Omit<ApiRequestOptions, "companyId">,
): Promise<AcceptInvitationResponse> {
  return apiPost("/invitations/accept", { invitationId }, acceptInvitationResponseSchema, {
    ...options,
    companyId: null,
  });
}

// ── Knowledge base (M3) ──────────────────────────────────────────────────────
// The company comes from the stored selection; the API checks it against the user's memberships and role.

const DOCUMENTS = "/knowledge/documents";
const documentPath = (id: string) => `${DOCUMENTS}/${encodeURIComponent(id)}`;

export function listDocuments(
  options: ApiRequestOptions & { includeArchived?: boolean },
): Promise<ListDocumentsResponse> {
  const query = options.includeArchived ? "?includeArchived=true" : "";
  return apiGet(`${DOCUMENTS}${query}`, listDocumentsResponseSchema, options);
}

/** Creates version 1 in `uploading` and returns a one-time upload target chosen by the server. */
export function createDocument(
  body: CreateDocumentRequest,
  options: ApiRequestOptions,
): Promise<DocumentUploadResponse> {
  return apiPost(DOCUMENTS, body, documentUploadResponseSchema, options);
}

/** Starts the next version of an existing document (same group). */
export function createDocumentVersion(
  documentId: string,
  body: CreateDocumentVersionRequest,
  options: ApiRequestOptions,
): Promise<DocumentUploadResponse> {
  return apiPost(`${documentPath(documentId)}/versions`, body, documentUploadResponseSchema, options);
}

/** Tells the API the upload finished; it checks the stored file and queues processing. */
export function requestIngest(documentId: string, options: ApiRequestOptions): Promise<KnowledgeDocument> {
  return apiPost(`${documentPath(documentId)}/ingest`, {}, knowledgeDocumentSchema, options);
}

/** Archives every version of the document. Files stay in private storage. */
export function archiveDocument(documentId: string, options: ApiRequestOptions): Promise<void> {
  return apiDelete(documentPath(documentId), options);
}

/** Admin "Test search" (M4): the passages of active documents that best match a question. */
export function searchKnowledge(
  body: KnowledgeSearchRequest,
  options: ApiRequestOptions,
): Promise<KnowledgeSearchResponse> {
  return apiPost("/knowledge/search", body, knowledgeSearchResponseSchema, options);
}
