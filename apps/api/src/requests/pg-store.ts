import { sql, type SQL } from "drizzle-orm";
import type { Database, Executor } from "../db/client";
import { withTenant } from "../db/scoped";
import { auditEvents } from "../db/schema";
import { prepareAuditEvent } from "../audit/audit";
import { AppError } from "../lib/app-error";
import { mapDbError } from "../tenancy/pg-store";
import type { TenantContext } from "../tenancy/types";
import type { CommentRecord, RequestRecord, RequestScope, RequestStore } from "./types";

/**
 * Postgres store for HR requests (migration 0015, policy 0005). Runs as app_api through withTenant, so RLS
 * limits rows to the caller's own requests — or the whole company's for admins/HR managers — and every
 * statement ALSO filters by company explicitly (defence in depth). Raw SQL: app_api's INSERT/UPDATE grants are
 * column-scoped.
 */

/** The 0015 trigger codes → API errors; the rest as in M2. */
export function mapRequestDbError(err: unknown): unknown {
  const e = err as { code?: string; cause?: { code?: string } };
  const code = e?.code ?? e?.cause?.code;
  if (code === "OTHR1") {
    return new AppError("CONFLICT", "The request can't move to that status from its current status.");
  }
  if (code === "OTHR2") return new AppError("FORBIDDEN", "You do not have permission to do that.");
  if (code === "OTHR3") {
    return new AppError("VALIDATION_FAILED", "Requests can only be assigned to an admin or HR manager.");
  }
  return mapDbError(err);
}

async function guard<T>(p: Promise<T>): Promise<T> {
  try {
    return await p;
  } catch (err) {
    throw mapRequestDbError(err);
  }
}

async function rows<T>(tx: Executor, query: SQL): Promise<T[]> {
  return (await tx.execute(query)) as unknown as T[];
}

const asDate = (v: Date | string) => (v instanceof Date ? v : new Date(v));
const asDateOrNull = (v: Date | string | null) => (v === null ? null : asDate(v));

interface RequestRow {
  id: string;
  number: number;
  requester_user_id: string;
  requester_name: string | null;
  assigned_to_user_id: string | null;
  assignee_name: string | null;
  conversation_id: string | null;
  source_message_id: string | null;
  subject: string;
  description: string;
  category: RequestRecord["category"];
  priority: RequestRecord["priority"];
  status: RequestRecord["status"];
  source: RequestRecord["source"];
  due_at: Date | string | null;
  first_response_at: Date | string | null;
  resolved_at: Date | string | null;
  closed_at: Date | string | null;
  created_at: Date | string;
  updated_at: Date | string;
  comment_count: number | string;
}

function toRequest(r: RequestRow): RequestRecord {
  return {
    id: r.id,
    number: Number(r.number),
    requesterUserId: r.requester_user_id,
    requesterName: r.requester_name ?? "Former member",
    assignedToUserId: r.assigned_to_user_id,
    assigneeName: r.assigned_to_user_id ? (r.assignee_name ?? "Former member") : null,
    conversationId: r.conversation_id,
    sourceMessageId: r.source_message_id,
    subject: r.subject,
    description: r.description,
    category: r.category,
    priority: r.priority,
    status: r.status,
    source: r.source,
    dueAt: asDateOrNull(r.due_at),
    firstResponseAt: asDateOrNull(r.first_response_at),
    resolvedAt: asDateOrNull(r.resolved_at),
    closedAt: asDateOrNull(r.closed_at),
    createdAt: asDate(r.created_at),
    updatedAt: asDate(r.updated_at),
    commentCount: Number(r.comment_count),
  };
}

/** A person's display name: their full name, or their email address while they haven't set one. */
const nameOf = (alias: string) => sql.raw(`coalesce(nullif(btrim(${alias}.full_name), ''), ${alias}.email)`);

function selectRequests(cid: string, where: SQL, tail: SQL = sql``): SQL {
  return sql`select r.id, r.number, r.requester_user_id, ${nameOf("rp")} as requester_name,
      r.assigned_to_user_id, ${nameOf("ap")} as assignee_name, r.conversation_id, r.source_message_id,
      r.subject, r.description, r.category, r.priority, r.status, r.source, r.due_at, r.first_response_at,
      r.resolved_at, r.closed_at, r.created_at, r.updated_at,
      (select count(*) from public.hr_request_comments c
        where c.company_id = r.company_id and c.request_id = r.id) as comment_count
    from public.hr_requests r
    left join public.user_profiles rp on rp.id = r.requester_user_id
    left join public.user_profiles ap on ap.id = r.assigned_to_user_id
    where r.company_id = ${cid} and ${where}
    ${tail}`;
}

interface CommentRow {
  id: string;
  request_id: string;
  author_user_id: string;
  author_name: string | null;
  author_is_hr: boolean;
  body: string;
  created_at: Date | string;
}

function toComment(c: CommentRow): CommentRecord {
  return {
    id: c.id,
    requestId: c.request_id,
    authorUserId: c.author_user_id,
    authorName: c.author_name ?? "Former member",
    authorManages: c.author_is_hr,
    body: c.body,
    createdAt: asDate(c.created_at),
  };
}

function requestScope(tx: Executor, ctx: TenantContext): RequestScope {
  const cid = ctx.companyId;

  async function getRequest(id: string, opts: { lock?: boolean } = {}) {
    const [r] = await rows<RequestRow>(
      tx,
      selectRequests(cid, sql`r.id = ${id}`, opts.lock ? sql`for update of r` : sql``),
    );
    return r ? toRequest(r) : null;
  }

  return {
    ctx,
    getRequest,

    async getRequestBySourceMessage(messageId) {
      const [r] = await rows<RequestRow>(tx, selectRequests(cid, sql`r.source_message_id = ${messageId}`));
      return r ? toRequest(r) : null;
    },

    async listRequests(f) {
      const conds: SQL[] = [
        sql`r.status in (${sql.join(
          f.statuses.map((s) => sql`${s}`),
          sql`, `,
        )})`,
      ];
      if (f.category) conds.push(sql`r.category = ${f.category}`);
      if (f.assignee === "unassigned") conds.push(sql`r.assigned_to_user_id is null`);
      else if (f.assignee) conds.push(sql`r.assigned_to_user_id = ${f.assignee}`);
      if (f.requesterUserId) conds.push(sql`r.requester_user_id = ${f.requesterUserId}`);
      if (f.createdFrom) conds.push(sql`r.created_at >= ${f.createdFrom.toISOString()}::timestamptz`);
      if (f.createdBefore) conds.push(sql`r.created_at < ${f.createdBefore.toISOString()}::timestamptz`);
      if (f.after) {
        conds.push(
          sql`(r.created_at, r.id) < (${f.after.at.toISOString()}::timestamptz, ${f.after.id}::uuid)`,
        );
      }
      const found = await rows<RequestRow>(
        tx,
        selectRequests(
          cid,
          sql.join(conds, sql` and `),
          sql`order by r.created_at desc, r.id desc limit ${f.limit}`,
        ),
      );
      return found.map(toRequest);
    },

    async insertRequest(n) {
      await tx.execute(sql`insert into public.hr_requests
          (id, company_id, requester_user_id, conversation_id, source_message_id, subject, description, category,
           source)
        values (${n.id}, ${cid}, ${ctx.userId}, ${n.conversationId}, ${n.sourceMessageId}, ${n.subject},
          ${n.description}, ${n.category}, ${n.source})`);
      const r = await getRequest(n.id);
      if (!r) throw new Error("inserted request not visible");
      return r;
    },

    async updateRequest(id, p) {
      const set: SQL[] = [];
      if (p.status !== undefined) set.push(sql`status = ${p.status}`);
      if (p.assignedToUserId !== undefined) set.push(sql`assigned_to_user_id = ${p.assignedToUserId}`);
      if (p.priority !== undefined) set.push(sql`priority = ${p.priority}`);
      if (p.category !== undefined) set.push(sql`category = ${p.category}`);
      if (p.dueAt !== undefined) {
        set.push(sql`due_at = ${p.dueAt === null ? null : p.dueAt.toISOString()}::timestamptz`);
      }
      if (p.firstResponseAt !== undefined) {
        set.push(sql`first_response_at = ${p.firstResponseAt.toISOString()}::timestamptz`);
      }
      if (set.length === 0) return getRequest(id);
      const updated = await rows<{ id: string }>(
        tx,
        sql`update public.hr_requests set ${sql.join(set, sql`, `)}
          where company_id = ${cid} and id = ${id} returning id`,
      );
      return updated.length ? getRequest(id) : null;
    },

    async listComments(requestId) {
      const found = await rows<CommentRow>(
        tx,
        sql`select c.id, c.request_id, c.author_user_id, ${nameOf("p")} as author_name,
            (c.author_user_id <> r.requester_user_id) as author_is_hr, c.body, c.created_at
          from public.hr_request_comments c
          join public.hr_requests r on r.company_id = c.company_id and r.id = c.request_id
          left join public.user_profiles p on p.id = c.author_user_id
          where c.company_id = ${cid} and c.request_id = ${requestId}
          order by c.created_at, c.id`,
      );
      return found.map(toComment);
    },

    async insertComment(c) {
      await tx.execute(sql`insert into public.hr_request_comments (id, company_id, request_id, author_user_id, body)
        values (${c.id}, ${cid}, ${c.requestId}, ${ctx.userId}, ${c.body})`);
      const [row] = await rows<CommentRow>(
        tx,
        sql`select c.id, c.request_id, c.author_user_id, ${nameOf("p")} as author_name,
            (c.author_user_id <> r.requester_user_id) as author_is_hr, c.body, c.created_at
          from public.hr_request_comments c
          join public.hr_requests r on r.company_id = c.company_id and r.id = c.request_id
          left join public.user_profiles p on p.id = c.author_user_id
          where c.company_id = ${cid} and c.id = ${c.id}`,
      );
      if (!row) throw new Error("inserted comment not visible");
      return toComment(row);
    },

    async getOwnAbstention(messageId) {
      const [m] = await rows<{ id: string; conversation_id: string }>(
        tx,
        sql`select m.id, m.conversation_id
          from public.messages m
          join public.conversations c on c.company_id = m.company_id and c.id = m.conversation_id
          where m.company_id = ${cid} and m.id = ${messageId} and m.role = 'assistant'
            and m.outcome = 'abstained' and c.user_id = ${ctx.userId}`,
      );
      return m ? { id: m.id, conversationId: m.conversation_id } : null;
    },

    async listManagers() {
      const found = await rows<{ user_id: string; name: string }>(
        tx,
        sql`select m.user_id, ${nameOf("p")} as name
          from public.company_memberships m
          join public.user_profiles p on p.id = m.user_id
          where m.company_id = ${cid} and m.status = 'active' and m.role in ('company_admin', 'hr_manager')
          order by lower(${nameOf("p")}), m.user_id`,
      );
      return found.map((r) => ({ userId: r.user_id, name: r.name }));
    },

    async emailsEnabled() {
      const [c] = await rows<{ hr_request_emails: boolean }>(
        tx,
        sql`select hr_request_emails from public.companies where id = ${cid}`,
      );
      return c?.hr_request_emails === true;
    },

    async enqueueJob(job) {
      const inserted = await rows<{ id: string }>(
        tx,
        sql`insert into public.jobs (company_id, type, idempotency_key, payload_json, correlation_id)
          values (${cid}, ${job.type}, ${job.idempotencyKey}, ${JSON.stringify(job.payload)}::jsonb,
            ${job.correlationId})
          on conflict (company_id, idempotency_key) do nothing
          returning id`,
      );
      return inserted.length > 0;
    },

    async recordAudit(event) {
      await tx
        .insert(auditEvents)
        .values({ ...prepareAuditEvent(event), companyId: cid, actorUserId: ctx.userId });
    },
  };
}

export class PgRequestStore implements RequestStore {
  constructor(private readonly database: Database) {}

  asTenant<T>(ctx: TenantContext, fn: (scope: RequestScope) => Promise<T>): Promise<T> {
    return guard(withTenant(this.database, ctx, (tx) => fn(requestScope(tx, ctx))));
  }
}
