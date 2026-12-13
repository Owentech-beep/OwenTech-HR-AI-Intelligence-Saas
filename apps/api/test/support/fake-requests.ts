import { prepareAuditEvent } from "../../src/audit/audit";
import { mapRequestDbError } from "../../src/requests/pg-store";
import type { CommentRecord, RequestRecord, RequestScope, RequestStore } from "../../src/requests/types";
import type { TenantContext } from "../../src/tenancy/types";
import type { FakeDataStore } from "./fake-store";
import type { FakeAssistantWorld } from "./fake-assistant";
import type { FakeKnowledgeWorld } from "./fake-knowledge";

/**
 * In-memory HR request store for route tests. Mirrors migration 0015 and policy 0005: visibility (own requests,
 * or the whole company's for active admins/HR managers), per-company numbering, the guard trigger's status
 * machine / requester limits / assignee rule (same SQLSTATE codes, mapped by the real mapRequestDbError), the
 * insert policy's "linked chat message must be my own abstention", append-only comments, and rollback on error.
 * Email jobs go into the knowledge world's job queue, where the worker picks them up.
 */
interface Row extends Omit<RequestRecord, "requesterName" | "assigneeName" | "commentCount"> {
  companyId: string;
}
interface Comment {
  id: string;
  companyId: string;
  requestId: string;
  authorUserId: string;
  body: string;
  createdAt: Date;
}
interface State {
  requests: Row[];
  comments: Comment[];
}

const dbError = (code: string, constraint?: string) =>
  Object.assign(new Error(`db ${code}`), { code, constraint_name: constraint });

const DAY = 24 * 60 * 60 * 1000;

export class FakeRequestWorld {
  state: State = { requests: [], comments: [] };
  clock: () => Date = () => new Date();
  private last = 0;

  constructor(
    private readonly data: FakeDataStore,
    private readonly assistant: FakeAssistantWorld,
    private readonly knowledge: FakeKnowledgeWorld,
  ) {}

  private stamp(): Date {
    const t = Math.max(this.clock().getTime(), this.last + 1);
    this.last = t;
    return new Date(t);
  }

  private async tx<T>(fn: () => Promise<T>): Promise<T> {
    const snapshot = structuredClone(this.state);
    const audit = this.data.state.audit.length;
    const jobs = structuredClone(this.knowledge.state.jobs);
    try {
      return await fn();
    } catch (err) {
      this.state = snapshot;
      this.data.state.audit.length = audit;
      this.knowledge.state.jobs = jobs;
      throw mapRequestDbError(err);
    }
  }

  store(): RequestStore {
    return {
      asTenant: <T>(ctx: TenantContext, fn: (scope: RequestScope) => Promise<T>) =>
        this.tx(() => fn(this.scope(ctx))),
    };
  }

  private manages(companyId: string, userId: string) {
    return this.data.state.memberships.some(
      (m) =>
        m.companyId === companyId &&
        m.userId === userId &&
        m.status === "active" &&
        (m.role === "company_admin" || m.role === "hr_manager"),
    );
  }

  private name(userId: string | null): string | null {
    if (!userId) return null;
    const p = this.data.state.profiles.find((x) => x.id === userId);
    return p ? (p.fullName?.trim() ? p.fullName : p.email) : null;
  }

  private view(r: Row): RequestRecord {
    const { companyId: _c, ...rest } = r;
    return structuredClone({
      ...rest,
      requesterName: this.name(r.requesterUserId) ?? "Former member",
      assigneeName: r.assignedToUserId ? (this.name(r.assignedToUserId) ?? "Former member") : null,
      commentCount: this.state.comments.filter((c) => c.companyId === r.companyId && c.requestId === r.id)
        .length,
    });
  }

  private isMember(companyId: string, userId: string) {
    return this.data.state.memberships.some((m) => m.companyId === companyId && m.userId === userId);
  }

  /** The 0015 guard trigger. */
  private guard(ctx: TenantContext, old: Row, next: Row) {
    if (old.status === "closed") throw dbError("OTHR1");
    const manager = this.manages(ctx.companyId, ctx.userId);
    if (!manager) {
      if (old.requesterUserId !== ctx.userId) throw dbError("OTHR2");
      const hrFields: (keyof Row)[] = [
        "assignedToUserId",
        "subject",
        "description",
        "category",
        "priority",
        "firstResponseAt",
      ];
      if (hrFields.some((k) => JSON.stringify(old[k]) !== JSON.stringify(next[k]))) throw dbError("OTHR2");
      if (old.dueAt?.getTime() !== next.dueAt?.getTime()) throw dbError("OTHR2");
      if (next.status !== old.status) {
        const ok =
          (next.status === "closed" &&
            ["open", "triaged", "in_progress", "waiting_for_employee"].includes(old.status)) ||
          (next.status === "in_progress" && old.status === "waiting_for_employee") ||
          (next.status === "in_progress" &&
            old.status === "resolved" &&
            !!old.resolvedAt &&
            old.resolvedAt.getTime() > this.clock().getTime() - 14 * DAY);
        if (!ok) throw dbError("OTHR1");
      }
    } else if (next.status !== old.status) {
      const allowed: Record<string, string[]> = {
        open: ["triaged", "in_progress", "resolved", "closed"],
        triaged: ["in_progress", "waiting_for_employee", "resolved", "closed"],
        in_progress: ["waiting_for_employee", "resolved", "closed"],
        waiting_for_employee: ["in_progress", "resolved", "closed"],
        resolved: ["closed", "in_progress"],
      };
      if (!(allowed[old.status] ?? []).includes(next.status)) throw dbError("OTHR1");
    }
    if (
      next.assignedToUserId &&
      next.assignedToUserId !== old.assignedToUserId &&
      !this.manages(next.companyId, next.assignedToUserId)
    ) {
      throw dbError("OTHR3");
    }
    if (next.status !== old.status) {
      if (next.status === "resolved") next.resolvedAt = this.clock();
      if (old.status === "resolved" && next.status !== "closed") next.resolvedAt = null;
      if (next.status === "closed") next.closedAt = this.clock();
    }
    next.updatedAt = this.stamp();
  }

  private scope(ctx: TenantContext): RequestScope {
    const cid = ctx.companyId;
    const visible = (r: Row) =>
      r.companyId === cid && (r.requesterUserId === ctx.userId || this.manages(cid, ctx.userId));
    const find = (id: string) => this.state.requests.find((r) => r.id === id && visible(r));
    const commentView = (c: Comment): CommentRecord => {
      const r = this.state.requests.find((x) => x.companyId === c.companyId && x.id === c.requestId)!;
      return {
        id: c.id,
        requestId: c.requestId,
        authorUserId: c.authorUserId,
        authorName: this.name(c.authorUserId) ?? "Former member",
        authorManages: c.authorUserId !== r.requesterUserId,
        body: c.body,
        createdAt: new Date(c.createdAt),
      };
    };

    return {
      ctx,
      getRequest: async (id) => {
        const r = find(id);
        return r ? this.view(r) : null;
      },
      getRequestBySourceMessage: async (messageId) => {
        const r = this.state.requests.find((x) => x.sourceMessageId === messageId && visible(x));
        return r ? this.view(r) : null;
      },
      listRequests: async (f) =>
        this.state.requests
          .filter(visible)
          .filter((r) => f.statuses.includes(r.status))
          .filter((r) => !f.category || r.category === f.category)
          .filter((r) =>
            f.assignee === "unassigned"
              ? r.assignedToUserId === null
              : !f.assignee || r.assignedToUserId === f.assignee,
          )
          .filter((r) => !f.requesterUserId || r.requesterUserId === f.requesterUserId)
          .filter((r) => !f.createdFrom || r.createdAt >= f.createdFrom)
          .filter((r) => !f.createdBefore || r.createdAt < f.createdBefore)
          .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime() || b.id.localeCompare(a.id))
          .filter(
            (r) =>
              !f.after ||
              r.createdAt.getTime() < f.after.at.getTime() ||
              (r.createdAt.getTime() === f.after.at.getTime() && r.id < f.after.id),
          )
          .slice(0, f.limit)
          .map((r) => this.view(r)),
      insertRequest: async (n) => {
        if (!this.isMember(cid, ctx.userId)) throw dbError("23503");
        if (n.sourceMessageId) {
          // Insert policy: the linked message must be the caller's own abstention.
          if (!(await this.scope(ctx).getOwnAbstention(n.sourceMessageId))) throw dbError("42501");
          if (this.state.requests.some((r) => r.sourceMessageId === n.sourceMessageId)) {
            throw dbError("23505", "hr_requests_source_message_key");
          }
        }
        const at = this.stamp();
        const row: Row = {
          id: n.id,
          companyId: cid,
          number:
            Math.max(0, ...this.state.requests.filter((r) => r.companyId === cid).map((r) => r.number)) + 1,
          requesterUserId: ctx.userId,
          assignedToUserId: null,
          conversationId: n.conversationId,
          sourceMessageId: n.sourceMessageId,
          subject: n.subject,
          description: n.description,
          category: n.category,
          priority: "normal",
          status: "open",
          source: n.source,
          dueAt: null,
          firstResponseAt: null,
          resolvedAt: null,
          closedAt: null,
          createdAt: at,
          updatedAt: at,
        };
        this.state.requests.push(row);
        return this.view(row);
      },
      updateRequest: async (id, p) => {
        const r = find(id);
        if (!r) return null;
        const next: Row = structuredClone(r);
        if (p.status !== undefined) next.status = p.status;
        if (p.assignedToUserId !== undefined) next.assignedToUserId = p.assignedToUserId;
        if (p.priority !== undefined) next.priority = p.priority;
        if (p.category !== undefined) next.category = p.category;
        if (p.dueAt !== undefined) next.dueAt = p.dueAt;
        if (p.firstResponseAt !== undefined) next.firstResponseAt = p.firstResponseAt;
        this.guard(ctx, r, next);
        Object.assign(r, next);
        return this.view(r);
      },
      listComments: async (requestId) =>
        this.state.comments
          .filter((c) => c.companyId === cid && c.requestId === requestId && find(requestId))
          .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
          .map(commentView),
      insertComment: async (c) => {
        const r = find(c.requestId);
        if (!r) throw dbError("42501");
        if (r.status === "closed") throw dbError("OTHR1");
        const row: Comment = {
          id: c.id,
          companyId: cid,
          requestId: c.requestId,
          authorUserId: ctx.userId,
          body: c.body,
          createdAt: this.stamp(),
        };
        this.state.comments.push(row);
        return commentView(row);
      },
      getOwnAbstention: async (messageId) => {
        const m = this.assistant.state.messages.find(
          (x) =>
            x.id === messageId && x.companyId === cid && x.role === "assistant" && x.outcome === "abstained",
        );
        if (!m) return null;
        const conv = this.assistant.state.conversations.find(
          (c) => c.id === m.conversationId && c.companyId === cid && c.userId === ctx.userId,
        );
        return conv ? { id: m.id, conversationId: conv.id } : null;
      },
      listManagers: async () =>
        this.data.state.memberships
          .filter(
            (m) =>
              m.companyId === cid &&
              m.status === "active" &&
              (m.role === "company_admin" || m.role === "hr_manager"),
          )
          .map((m) => ({ userId: m.userId, name: this.name(m.userId) ?? "" }))
          .sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase())),
      emailsEnabled: async () =>
        this.data.state.companies.find((c) => c.id === cid)?.hrRequestEmails === true,
      enqueueJob: async (job) => this.knowledge.enqueue(cid, job),
      recordAudit: async (event) => {
        this.data.state.audit.push({ ...prepareAuditEvent(event), companyId: cid, actorUserId: ctx.userId });
      },
    };
  }

  // ── Test helpers ──
  request(id: string) {
    return this.state.requests.find((r) => r.id === id);
  }
  /** Moves a request's resolved_at into the past (reopen-window tests). */
  backdateResolved(id: string, days: number) {
    const r = this.request(id)!;
    r.resolvedAt = new Date(this.clock().getTime() - days * DAY);
  }
}
