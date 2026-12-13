import {
  ErrorCode,
  assigneesResponseSchema,
  companyResponseSchema,
  createHrRequestResponseSchema,
  hrRequestCommentResponseSchema,
  hrRequestDetailSchema,
  hrRequestResponseSchema,
  listHrRequestsResponseSchema,
  type CompanyResponse,
  type CreateHrRequestResponse,
  type HrRequestCommentResponse,
  type HrRequestDetail,
  type HrRequestSummary,
  type ListHrRequestsResponse,
  type RequestCategory,
  type RequestPerson,
  type RequestPriority,
  type RequestStatus,
} from "@owentech/shared";
import { ApiError, apiGet, apiPatch, apiPost, type ApiRequestOptions } from "./api";

/** API calls for HR requests (M6). Contracts come from @owentech/shared. */

export interface RequestFilters {
  /** "open" = everything not closed (the API default); otherwise one status. */
  status: "open" | RequestStatus;
  category: RequestCategory | "";
  /** HR only: "", "me", "unassigned" or a user id. */
  assignee: string;
  from: string;
  to: string;
}

export const DEFAULT_FILTERS: RequestFilters = {
  status: "open",
  category: "",
  assignee: "",
  from: "",
  to: "",
};

export function filtersToQuery(f: RequestFilters, cursor?: string | null): string {
  const p = new URLSearchParams();
  if (f.status !== "open") p.set("status", f.status);
  if (f.category) p.set("category", f.category);
  if (f.assignee) p.set("assignee", f.assignee);
  if (f.from) p.set("from", f.from);
  if (f.to) p.set("to", f.to);
  if (cursor) p.set("cursor", cursor);
  const qs = p.toString();
  return qs ? `?${qs}` : "";
}

export function listRequests(
  filters: RequestFilters,
  options: ApiRequestOptions & { cursor?: string | null },
): Promise<ListHrRequestsResponse> {
  return apiGet(
    `/hr-requests${filtersToQuery(filters, options.cursor)}`,
    listHrRequestsResponseSchema,
    options,
  );
}

export function fetchRequest(id: string, options: ApiRequestOptions): Promise<HrRequestDetail> {
  return apiGet(`/hr-requests/${encodeURIComponent(id)}`, hrRequestDetailSchema, options);
}

export function createRequest(
  body: { subject: string; description: string; category: RequestCategory; sourceMessageId?: string },
  options: ApiRequestOptions,
): Promise<CreateHrRequestResponse> {
  return apiPost("/hr-requests", body, createHrRequestResponseSchema, options);
}

export async function updateRequest(
  id: string,
  body: {
    status?: RequestStatus;
    assignedToUserId?: string | null;
    priority?: RequestPriority;
    category?: RequestCategory;
    dueAt?: string | null;
  },
  options: ApiRequestOptions,
): Promise<HrRequestSummary> {
  return (await apiPatch(`/hr-requests/${encodeURIComponent(id)}`, body, hrRequestResponseSchema, options))
    .request;
}

export function addComment(
  id: string,
  body: string,
  options: ApiRequestOptions,
): Promise<HrRequestCommentResponse> {
  return apiPost(
    `/hr-requests/${encodeURIComponent(id)}/comments`,
    { body },
    hrRequestCommentResponseSchema,
    options,
  );
}

export async function listAssignees(options: ApiRequestOptions): Promise<RequestPerson[]> {
  return (await apiGet("/hr-requests/assignees", assigneesResponseSchema, options)).assignees;
}

export function fetchCompany(options: ApiRequestOptions): Promise<CompanyResponse> {
  return apiGet("/company", companyResponseSchema, options);
}

export function setRequestEmails(enabled: boolean, options: ApiRequestOptions): Promise<CompanyResponse> {
  return apiPatch("/company", { hrRequestEmails: enabled }, companyResponseSchema, options);
}

/** Plain-words message for a failed request action. */
export function requestErrorCopy(err: unknown, fallback = "Something went wrong. Try again."): string {
  if (err instanceof ApiError) {
    switch (err.code) {
      case ErrorCode.VALIDATION_FAILED:
      case ErrorCode.CONFLICT:
        return err.message;
      case ErrorCode.RESOURCE_NOT_FOUND:
        return "This request wasn’t found. It may belong to someone else.";
      case ErrorCode.FORBIDDEN:
        return "You don’t have permission to do that.";
      case ErrorCode.RATE_LIMITED:
        return "You’ve done that a lot in a short time. Please wait a few minutes.";
      case ErrorCode.UNAUTHENTICATED:
        return "Your session has ended. Sign in again to continue.";
      case ErrorCode.COMPANY_SUSPENDED:
        return "This company’s workspace is paused. Contact your company admin.";
      default:
        return err.requestId
          ? `${fallback} If it keeps happening, quote reference ${err.requestId}.`
          : fallback;
    }
  }
  return "We couldn’t reach OwenTech. Check your connection and try again.";
}

/** "14 Dec" / "14 Dec 2025" (South African English). */
export function shortDate(iso: string, now = new Date()): string {
  const d = new Date(iso);
  return new Intl.DateTimeFormat("en-ZA", {
    day: "numeric",
    month: "short",
    ...(d.getFullYear() !== now.getFullYear() ? { year: "numeric" } : {}),
  }).format(d);
}

export function dateTime(iso: string): string {
  return new Intl.DateTimeFormat("en-ZA", {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date(iso));
}
