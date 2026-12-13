import type { RequestCategory, RequestPriority, RequestSource, RequestStatus } from "@owentech/shared";
import type { AuditEventInput } from "../audit/audit";
import type { TenantContext } from "../tenancy/types";

/** A request as the API role sees it (RLS: own requests, or all of the company's for admins/HR managers). */
export interface RequestRecord {
  id: string;
  number: number;
  requesterUserId: string;
  requesterName: string;
  assignedToUserId: string | null;
  assigneeName: string | null;
  conversationId: string | null;
  sourceMessageId: string | null;
  subject: string;
  description: string;
  category: RequestCategory;
  priority: RequestPriority;
  status: RequestStatus;
  source: RequestSource;
  dueAt: Date | null;
  firstResponseAt: Date | null;
  resolvedAt: Date | null;
  closedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
  commentCount: number;
}

export interface CommentRecord {
  id: string;
  requestId: string;
  authorUserId: string;
  authorName: string;
  /** The author is (currently) an active company admin or HR manager. */
  authorManages: boolean;
  body: string;
  createdAt: Date;
}

export interface RequestFilter {
  statuses: RequestStatus[];
  category: RequestCategory | null;
  /** A user id, "unassigned", or null for anyone. */
  assignee: string | "unassigned" | null;
  /** Only requests raised by this user. */
  requesterUserId: string | null;
  createdFrom: Date | null;
  createdBefore: Date | null;
  /** Keyset pagination: rows strictly after this (created_at desc, id desc). */
  after: { at: Date; id: string } | null;
  limit: number;
}

export interface RequestPatch {
  status?: RequestStatus;
  assignedToUserId?: string | null;
  priority?: RequestPriority;
  category?: RequestCategory;
  dueAt?: Date | null;
  firstResponseAt?: Date;
}

export interface NewRequest {
  id: string;
  subject: string;
  description: string;
  category: RequestCategory;
  source: RequestSource;
  conversationId: string | null;
  sourceMessageId: string | null;
}

export interface Person {
  userId: string;
  name: string;
}

export interface JobInput {
  type: string;
  idempotencyKey: string;
  payload: Record<string, unknown>;
  correlationId: string | null;
}

/** Tenant-scoped HR request queries (runs as app_api with the caller's company and user). */
export interface RequestScope {
  readonly ctx: TenantContext;
  getRequest(id: string, opts?: { lock?: boolean }): Promise<RequestRecord | null>;
  getRequestBySourceMessage(messageId: string): Promise<RequestRecord | null>;
  listRequests(filter: RequestFilter): Promise<RequestRecord[]>;
  insertRequest(r: NewRequest): Promise<RequestRecord>;
  updateRequest(id: string, patch: RequestPatch): Promise<RequestRecord | null>;
  listComments(requestId: string): Promise<CommentRecord[]>;
  insertComment(c: { id: string; requestId: string; body: string }): Promise<CommentRecord>;
  /** The caller's OWN abstained assistant message (null otherwise, including other people's). */
  getOwnAbstention(messageId: string): Promise<{ id: string; conversationId: string } | null>;
  /** Active company admins and HR managers of the company (the possible assignees). */
  listManagers(): Promise<Person[]>;
  /** The company's hr_request_emails switch. */
  emailsEnabled(): Promise<boolean>;
  /** Inserts a job unless one with the same idempotency key exists. Returns whether it was inserted. */
  enqueueJob(job: JobInput): Promise<boolean>;
  recordAudit(event: AuditEventInput): Promise<void>;
}

export interface RequestStore {
  asTenant<T>(ctx: TenantContext, fn: (scope: RequestScope) => Promise<T>): Promise<T>;
}
