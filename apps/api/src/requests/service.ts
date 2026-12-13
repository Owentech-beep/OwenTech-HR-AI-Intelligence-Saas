import { randomUUID } from "node:crypto";
import {
  REQUESTS_PAGE_SIZE,
  WITHDRAWABLE,
  canHrMoveTo,
  canReopen,
  hasPermission,
  type AssigneesResponse,
  type CreateHrRequest,
  type CreateHrRequestComment,
  type CreateHrRequestResponse,
  type HrRequestCommentResponse,
  type HrRequestDetail,
  type HrRequestResponse,
  type HrRequestSummary,
  type ListHrRequestsQuery,
  type ListHrRequestsResponse,
  type RequestStatus,
  type UpdateHrRequest,
} from "@owentech/shared";
import { AppError } from "../lib/app-error";
import type { Logger } from "../lib/logger";
import { countSaIdNumbers } from "../knowledge/ingestion/sensitive";
import type { TenantContext } from "../tenancy/types";
import { NOTIFY_EMAIL_JOB_TYPE, type NotifyPayload, type NotifyTemplate } from "./notifications";
import type { CommentRecord, RequestPatch, RequestRecord, RequestScope, RequestStore } from "./types";

/**
 * HR requests (M6 plan §4–§7). The database enforces visibility (RLS), the status machine and the assignee rule
 * (guard trigger); this service applies the same rules first so callers get clear errors, and does the parts
 * the database can't: one request per abstention, the automatic status change when the employee replies,
 * first-response time, audit events and email jobs. Request text is never logged, audited or emailed.
 */

export interface RequestServiceDeps {
  store: RequestStore;
  logger: Logger;
  now?: () => Date;
}

const DEFAULT_STATUSES: RequestStatus[] = [
  "open",
  "triaged",
  "in_progress",
  "waiting_for_employee",
  "resolved",
];
/** South African dates (the business runs on SAST, UTC+2, no daylight saving). */
const SAST = "+02:00";

const notFound = () => new AppError("RESOURCE_NOT_FOUND", "The requested resource was not found.");
const forbidden = () => new AppError("FORBIDDEN", "You do not have permission to do that.");

function rejectIdNumbers(...texts: string[]) {
  if (texts.some((t) => countSaIdNumbers(t) > 0)) {
    throw new AppError(
      "VALIDATION_FAILED",
      "Please remove the ID number. HR requests must not include ID numbers, bank or medical details.",
    );
  }
}

const iso = (d: Date | null) => (d ? d.toISOString() : null);

export function toSummary(r: RequestRecord): HrRequestSummary {
  return {
    id: r.id,
    number: r.number,
    subject: r.subject,
    category: r.category,
    priority: r.priority,
    status: r.status,
    source: r.source,
    requester: { userId: r.requesterUserId, name: r.requesterName },
    assignee: r.assignedToUserId ? { userId: r.assignedToUserId, name: r.assigneeName ?? "" } : null,
    dueAt: iso(r.dueAt),
    createdAt: r.createdAt.toISOString(),
    updatedAt: r.updatedAt.toISOString(),
    resolvedAt: iso(r.resolvedAt),
    commentCount: r.commentCount,
  };
}

function toComment(c: CommentRecord) {
  return {
    id: c.id,
    author: { userId: c.authorUserId, name: c.authorName },
    fromHr: c.authorManages,
    body: c.body,
    createdAt: c.createdAt.toISOString(),
  };
}

export function encodeRequestCursor(r: RequestRecord): string {
  return Buffer.from(JSON.stringify({ t: r.createdAt.toISOString(), id: r.id })).toString("base64url");
}

function decodeRequestCursor(cursor: string): { at: Date; id: string } {
  try {
    const v = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")) as { t?: unknown; id?: unknown };
    const at = new Date(String(v.t));
    const id = String(v.id);
    if (Number.isNaN(at.getTime()) || !/^[0-9a-f-]{36}$/i.test(id)) throw new Error("bad cursor");
    return { at, id };
  } catch {
    throw new AppError("VALIDATION_FAILED", "The request did not pass validation.");
  }
}

function sastDay(date: string, plusDays = 0): Date {
  const d = new Date(`${date}T00:00:00${SAST}`);
  d.setUTCDate(d.getUTCDate() + plusDays);
  return d;
}

export function createRequestService({ store, logger, now = () => new Date() }: RequestServiceDeps) {
  const manages = (ctx: TenantContext) => hasPermission(ctx.role, "requests.manage");

  /** Queues one email job (same transaction as the change) unless the company turned emails off. */
  async function notify(
    s: RequestScope,
    r: RequestRecord,
    template: NotifyTemplate,
    audience: NotifyPayload["audience"],
    recipients: string[],
    key: string,
    correlationId: string | null,
  ) {
    const to = [...new Set(recipients)].filter((id) => id !== s.ctx.userId).slice(0, 50);
    if (to.length === 0 || !(await s.emailsEnabled())) return;
    const payload: NotifyPayload = {
      template,
      requestId: r.id,
      number: r.number,
      category: r.category,
      status: r.status,
      audience,
      recipients: to,
    };
    await s.enqueueJob({
      type: NOTIFY_EMAIL_JOB_TYPE,
      idempotencyKey: `notify:${key}`.slice(0, 200),
      payload,
      correlationId,
    });
  }

  /** Who hears from the requester: the assignee, or every admin/HR manager while unassigned. */
  async function hrRecipients(s: RequestScope, r: RequestRecord): Promise<string[]> {
    if (r.assignedToUserId) return [r.assignedToUserId];
    return (await s.listManagers()).map((m) => m.userId);
  }

  function detail(ctx: TenantContext, r: RequestRecord, comments: CommentRecord[]): HrRequestDetail {
    const isRequester = r.requesterUserId === ctx.userId;
    const manager = manages(ctx);
    const replyReopens = isRequester && r.status === "resolved" && canReopen(r.resolvedAt, now());
    return {
      request: {
        ...toSummary(r),
        description: r.description,
        conversationId: isRequester ? r.conversationId : null,
        firstResponseAt: iso(r.firstResponseAt),
        closedAt: iso(r.closedAt),
      },
      comments: comments.map(toComment),
      can: {
        manage: manager,
        comment: r.status !== "closed" && (manager || r.status !== "resolved" || replyReopens),
        withdraw: isRequester && WITHDRAWABLE.includes(r.status),
        replyReopens,
      },
    };
  }

  return {
    async create(
      ctx: TenantContext,
      body: CreateHrRequest,
      correlationId: string | null,
    ): Promise<{ status: 200 | 201; body: CreateHrRequestResponse }> {
      rejectIdNumbers(body.subject, body.description);
      const result = await store.asTenant(ctx, async (s) => {
        let conversationId: string | null = null;
        if (body.sourceMessageId) {
          const existing = await s.getRequestBySourceMessage(body.sourceMessageId);
          if (existing) return { existing: true, request: existing };
          const abstention = await s.getOwnAbstention(body.sourceMessageId);
          // Someone else's message, a normal answer or an unknown id: all the same 404.
          if (!abstention) throw notFound();
          conversationId = abstention.conversationId;
        }
        const r = await s.insertRequest({
          id: randomUUID(),
          subject: body.subject,
          description: body.description,
          category: body.category,
          source: body.sourceMessageId ? "assistant" : "employee_portal",
          conversationId,
          sourceMessageId: body.sourceMessageId ?? null,
        });
        await s.recordAudit({
          action: "hr_request.created",
          targetType: "hr_request",
          targetId: r.id,
          metadata: { number: r.number, category: r.category, source: r.source },
          requestId: correlationId,
        });
        const managers = (await s.listManagers()).map((m) => m.userId);
        await notify(s, r, "request_created", "hr", managers, `created:${r.id}`, correlationId);
        return { existing: false, request: r };
      });
      logger.info(
        { companyId: ctx.companyId, requestId: result.request.id, existing: result.existing },
        "hr request created",
      );
      return {
        status: result.existing ? 200 : 201,
        body: { request: toSummary(result.request), existing: result.existing },
      };
    },

    async list(ctx: TenantContext, q: ListHrRequestsQuery): Promise<ListHrRequestsResponse> {
      const manager = manages(ctx);
      const assignee = manager && q.assignee ? (q.assignee === "me" ? ctx.userId : q.assignee) : null;
      const rows = await store.asTenant(ctx, (s) =>
        s.listRequests({
          statuses: q.status?.length ? q.status : DEFAULT_STATUSES,
          category: q.category ?? null,
          assignee,
          // RLS already limits non-HR callers to their own; the filter says so explicitly (defence in depth).
          requesterUserId: !manager || q.mine ? ctx.userId : null,
          createdFrom: q.from ? sastDay(q.from) : null,
          createdBefore: q.to ? sastDay(q.to, 1) : null,
          after: q.cursor ? decodeRequestCursor(q.cursor) : null,
          limit: REQUESTS_PAGE_SIZE + 1,
        }),
      );
      const page = rows.slice(0, REQUESTS_PAGE_SIZE);
      return {
        requests: page.map(toSummary),
        nextCursor: rows.length > REQUESTS_PAGE_SIZE ? encodeRequestCursor(page.at(-1)!) : null,
      };
    },

    async get(ctx: TenantContext, id: string): Promise<HrRequestDetail> {
      return store.asTenant(ctx, async (s) => {
        const r = await s.getRequest(id);
        if (!r) throw notFound();
        return detail(ctx, r, await s.listComments(id));
      });
    },

    async assignees(ctx: TenantContext): Promise<AssigneesResponse> {
      return { assignees: await store.asTenant(ctx, (s) => s.listManagers()) };
    },

    async update(
      ctx: TenantContext,
      id: string,
      body: UpdateHrRequest,
      correlationId: string | null,
    ): Promise<HrRequestResponse> {
      const manager = manages(ctx);
      const updated = await store.asTenant(ctx, async (s) => {
        const r = await s.getRequest(id, { lock: true });
        if (!r) throw notFound();
        if (r.status === "closed")
          throw new AppError("CONFLICT", "This request is closed and can't be changed.");

        const patch: RequestPatch = {};
        if (!manager) {
          // A requester may only withdraw their own unresolved request.
          const keys = Object.entries(body)
            .filter(([, v]) => v !== undefined)
            .map(([k]) => k);
          if (r.requesterUserId !== ctx.userId || keys.length !== 1 || body.status !== "closed")
            throw forbidden();
          if (!WITHDRAWABLE.includes(r.status)) {
            throw new AppError("CONFLICT", "This request can't be withdrawn now.");
          }
          patch.status = "closed";
        } else {
          if (body.status !== undefined && body.status !== r.status) {
            if (!canHrMoveTo(r.status, body.status)) {
              throw new AppError(
                "CONFLICT",
                "The request can't move to that status from its current status.",
              );
            }
            patch.status = body.status;
          }
          if (body.assignedToUserId !== undefined && body.assignedToUserId !== r.assignedToUserId) {
            if (body.assignedToUserId !== null) {
              const ok = (await s.listManagers()).some((m) => m.userId === body.assignedToUserId);
              if (!ok) {
                throw new AppError(
                  "VALIDATION_FAILED",
                  "Requests can only be assigned to an admin or HR manager.",
                );
              }
            }
            patch.assignedToUserId = body.assignedToUserId;
          }
          if (body.priority !== undefined && body.priority !== r.priority) patch.priority = body.priority;
          if (body.category !== undefined && body.category !== r.category) patch.category = body.category;
          if (body.dueAt !== undefined) {
            const due = body.dueAt === null ? null : new Date(body.dueAt);
            if ((due?.getTime() ?? null) !== (r.dueAt?.getTime() ?? null)) patch.dueAt = due;
          }
          if (Object.keys(patch).length && !r.firstResponseAt && r.requesterUserId !== ctx.userId) {
            patch.firstResponseAt = now();
          }
        }
        const fields = Object.keys(patch).filter((k) => k !== "firstResponseAt");
        if (fields.length === 0) return r;

        const next = await s.updateRequest(id, patch);
        if (!next) throw notFound();
        await s.recordAudit({
          action: "hr_request.updated",
          targetType: "hr_request",
          targetId: id,
          metadata: {
            number: r.number,
            fields,
            ...(patch.status ? { fromStatus: r.status, toStatus: patch.status } : {}),
            ...(patch.assignedToUserId !== undefined
              ? { assignedToUserId: patch.assignedToUserId ?? "none" }
              : {}),
          },
          requestId: correlationId,
        });
        const stamp = next.updatedAt.getTime();
        if (patch.status) {
          await notify(
            s,
            next,
            "request_status",
            "requester",
            [next.requesterUserId],
            `status:${id}:${stamp}`,
            correlationId,
          );
        }
        if (patch.assignedToUserId) {
          await notify(
            s,
            next,
            "request_assigned",
            "hr",
            [patch.assignedToUserId],
            `assigned:${id}:${stamp}`,
            correlationId,
          );
        }
        return next;
      });
      return { request: toSummary(updated) };
    },

    async comment(
      ctx: TenantContext,
      id: string,
      body: CreateHrRequestComment,
      correlationId: string | null,
    ): Promise<HrRequestCommentResponse> {
      rejectIdNumbers(body.body);
      const result = await store.asTenant(ctx, async (s) => {
        const r = await s.getRequest(id, { lock: true });
        if (!r) throw notFound();
        if (r.status === "closed")
          throw new AppError("CONFLICT", "This request is closed. Please raise a new request.");
        const isRequester = r.requesterUserId === ctx.userId;

        // The requester's reply moves the request back to HR.
        const patch: RequestPatch = {};
        if (isRequester) {
          if (r.status === "waiting_for_employee") patch.status = "in_progress";
          if (r.status === "resolved") {
            if (!canReopen(r.resolvedAt, now())) {
              throw new AppError(
                "CONFLICT",
                "This request was resolved more than 14 days ago. Please raise a new request.",
              );
            }
            patch.status = "in_progress";
          }
        } else if (!r.firstResponseAt) {
          patch.firstResponseAt = now();
        }

        const comment = await s.insertComment({ id: randomUUID(), requestId: id, body: body.body });
        const next = Object.keys(patch).length ? ((await s.updateRequest(id, patch)) ?? r) : r;
        await s.recordAudit({
          action: "hr_request.commented",
          targetType: "hr_request",
          targetId: id,
          metadata: {
            number: r.number,
            fromHr: !isRequester,
            ...(patch.status ? { fromStatus: r.status, toStatus: patch.status } : {}),
          },
          requestId: correlationId,
        });
        if (isRequester) {
          await notify(
            s,
            next,
            "request_comment",
            "hr",
            await hrRecipients(s, next),
            `comment:${comment.id}`,
            correlationId,
          );
        } else {
          await notify(
            s,
            next,
            "request_comment",
            "requester",
            [next.requesterUserId],
            `comment:${comment.id}`,
            correlationId,
          );
        }
        return { comment, request: { ...next, commentCount: r.commentCount + 1 } };
      });
      return { comment: toComment(result.comment), request: toSummary(result.request) };
    },
  };
}

export type RequestService = ReturnType<typeof createRequestService>;
