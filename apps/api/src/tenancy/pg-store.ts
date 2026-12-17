import { and, asc, eq, sql, type SQL } from "drizzle-orm";
import type { CompanyRole, CompanyStatus } from "@owentech/shared";
import type { Database, Executor } from "../db/client";
import { withTenant, withUser } from "../db/scoped";
import { auditEvents, companies, companyInvitations, companyMemberships, userProfiles } from "../db/schema";
import { prepareAuditEvent, type AuditEventInput } from "../audit/audit";
import { AppError } from "../lib/app-error";
import type {
  AcceptOutcome,
  CompanyRecord,
  DataStore,
  InvitationPreviewRecord,
  InvitationRecord,
  MemberRecord,
  PlatformCompanyRecord,
  TenantContext,
  TenantScope,
  UserContext,
  UserScope,
} from "./types";

/** Maps the SQLSTATEs raised by database/migrations/0005_privileged_functions.sql and 0020 to API errors. */
export function mapDbError(err: unknown): unknown {
  const code = (err as { code?: string } | null)?.code ?? (err as { cause?: { code?: string } })?.cause?.code;
  switch (code) {
    case "OTNF1":
      return new AppError("RESOURCE_NOT_FOUND", "The requested resource was not found.");
    case "OTEM1":
      return new AppError("FORBIDDEN", "This invitation was sent to a different email address.");
    case "OTPA1":
      return new AppError("FORBIDDEN", "You do not have access to this resource.");
    case "OTST1":
      return new AppError("CONFLICT", "The company cannot move to that status from its current status.");
    case "OTUN1":
      return new AppError("UNAUTHENTICATED", "Sign in to continue.");
    // Role guards (migration 0020). The service checks first, so these only fire if that check is ever missed.
    case "OTRG1":
      return new AppError("FORBIDDEN", "You do not have permission to do that.");
    case "OTRG2":
      return new AppError("LAST_ADMIN", "A company needs at least one active company admin.");
    case "23505":
      return new AppError("CONFLICT", "A record with these details already exists.");
    default:
      return err;
  }
}

/** Raw query rows (used for the SECURITY DEFINER function calls). */
async function rawRows<T>(tx: Executor, query: SQL): Promise<T[]> {
  return (await tx.execute(query)) as unknown as T[];
}

async function guard<T>(p: Promise<T>): Promise<T> {
  try {
    return await p;
  } catch (err) {
    throw mapDbError(err);
  }
}

const iso = (v: unknown): Date => (v instanceof Date ? v : new Date(String(v)));

const companyColumns = {
  id: companies.id,
  name: companies.name,
  slug: companies.slug,
  status: companies.status,
  timezone: companies.timezone,
  planCode: companies.planCode,
  hrManagersCanInvite: companies.hrManagersCanInvite,
  hrRequestEmails: companies.hrRequestEmails,
};

const memberColumns = {
  membershipId: companyMemberships.id,
  userId: companyMemberships.userId,
  fullName: userProfiles.fullName,
  email: userProfiles.email,
  role: companyMemberships.role,
  status: companyMemberships.status,
  createdAt: companyMemberships.createdAt,
};

const invitationColumns = {
  id: companyInvitations.id,
  email: companyInvitations.email,
  role: companyInvitations.role,
  status: companyInvitations.status,
  expiresAt: companyInvitations.expiresAt,
  lastSentAt: companyInvitations.lastSentAt,
  createdAt: companyInvitations.createdAt,
};

function tenantScope(tx: Executor, ctx: TenantContext): TenantScope {
  const cid = ctx.companyId;

  const memberById = async (membershipId: string, lock: boolean): Promise<MemberRecord | null> => {
    const q = tx
      .select(memberColumns)
      .from(companyMemberships)
      .innerJoin(userProfiles, eq(userProfiles.id, companyMemberships.userId))
      .where(and(eq(companyMemberships.companyId, cid), eq(companyMemberships.id, membershipId)));
    const rows = lock ? await q.for("update", { of: companyMemberships }) : await q;
    return rows[0] ?? null;
  };

  return {
    ctx,

    async getCompany(): Promise<CompanyRecord | null> {
      const rows = await tx.select(companyColumns).from(companies).where(eq(companies.id, cid));
      return rows[0] ?? null;
    },

    async updateCompany(patch) {
      const set: Partial<typeof companies.$inferInsert> = {};
      if (patch.name !== undefined) set.name = patch.name;
      if (patch.timezone !== undefined) set.timezone = patch.timezone;
      if (patch.hrManagersCanInvite !== undefined) set.hrManagersCanInvite = patch.hrManagersCanInvite;
      if (patch.hrRequestEmails !== undefined) set.hrRequestEmails = patch.hrRequestEmails;
      const rows = await tx.update(companies).set(set).where(eq(companies.id, cid)).returning(companyColumns);
      return rows[0] ?? null;
    },

    async listMembers() {
      return tx
        .select(memberColumns)
        .from(companyMemberships)
        .innerJoin(userProfiles, eq(userProfiles.id, companyMemberships.userId))
        .where(eq(companyMemberships.companyId, cid))
        .orderBy(asc(userProfiles.email), asc(companyMemberships.id));
    },

    async lockActiveAdminIds() {
      const rows = await tx
        .select({ id: companyMemberships.id })
        .from(companyMemberships)
        .where(
          and(
            eq(companyMemberships.companyId, cid),
            eq(companyMemberships.role, "company_admin"),
            eq(companyMemberships.status, "active"),
          ),
        )
        .orderBy(asc(companyMemberships.id))
        .for("update");
      return rows.map((r) => r.id);
    },

    getMemberForUpdate: (membershipId) => memberById(membershipId, true),

    async updateMember(membershipId, patch) {
      const set: Partial<typeof companyMemberships.$inferInsert> = {};
      if (patch.role !== undefined) set.role = patch.role;
      if (patch.status !== undefined) set.status = patch.status;
      const rows = await tx
        .update(companyMemberships)
        .set(set)
        .where(and(eq(companyMemberships.companyId, cid), eq(companyMemberships.id, membershipId)))
        .returning({ id: companyMemberships.id });
      if (!rows[0]) return null;
      return memberById(membershipId, false);
    },

    async hasActiveMemberWithEmail(email) {
      const rows = await tx
        .select({ id: companyMemberships.id })
        .from(companyMemberships)
        .innerJoin(userProfiles, eq(userProfiles.id, companyMemberships.userId))
        .where(
          and(
            eq(companyMemberships.companyId, cid),
            eq(companyMemberships.status, "active"),
            eq(userProfiles.email, email.toLowerCase()),
          ),
        )
        .limit(1);
      return rows.length > 0;
    },

    async findPendingInvitationForUpdate(email) {
      const rows = await tx
        .select(invitationColumns)
        .from(companyInvitations)
        .where(
          and(
            eq(companyInvitations.companyId, cid),
            eq(companyInvitations.email, email.toLowerCase()),
            eq(companyInvitations.status, "pending"),
          ),
        )
        .for("update");
      return rows[0] ?? null;
    },

    async getInvitationForUpdate(id) {
      const rows = await tx
        .select(invitationColumns)
        .from(companyInvitations)
        .where(and(eq(companyInvitations.companyId, cid), eq(companyInvitations.id, id)))
        .for("update");
      return rows[0] ?? null;
    },

    async insertInvitation(input) {
      // Raw SQL on purpose: app_api's INSERT grant is column-scoped, and Drizzle's insert names every column
      // (sending DEFAULT for id/created_at/updated_at), which Postgres rejects as "permission denied".
      const rows = await guard(
        rawRows<{
          id: string;
          email: string;
          role: InvitationRecord["role"];
          status: InvitationRecord["status"];
          expires_at: string;
          last_sent_at: string | null;
          created_at: string;
        }>(
          tx,
          sql`insert into public.company_invitations (company_id, email, role, status, invited_by, expires_at)
              values (${cid}::uuid, ${input.email.toLowerCase()}, ${input.role}, 'pending', ${ctx.userId}::uuid,
                      ${input.expiresAt.toISOString()}::timestamptz)
              returning id, email, role, status,
                        to_jsonb(expires_at) #>> '{}' as expires_at,
                        to_jsonb(last_sent_at) #>> '{}' as last_sent_at,
                        to_jsonb(created_at) #>> '{}' as created_at`,
        ),
      );
      const r = rows[0]!;
      return {
        id: r.id,
        email: r.email,
        role: r.role,
        status: r.status,
        expiresAt: iso(r.expires_at),
        lastSentAt: r.last_sent_at === null ? null : iso(r.last_sent_at),
        createdAt: iso(r.created_at),
      };
    },

    async updateInvitation(id, patch) {
      const set: Partial<typeof companyInvitations.$inferInsert> = {};
      if (patch.role !== undefined) {
        set.role = patch.role;
        set.invitedBy = ctx.userId;
      }
      if (patch.status !== undefined) set.status = patch.status;
      if (patch.expiresAt !== undefined) set.expiresAt = patch.expiresAt;
      if (patch.lastSentAt !== undefined) set.lastSentAt = patch.lastSentAt;
      if (patch.revokedAt !== undefined) set.revokedAt = patch.revokedAt;
      const rows = await tx
        .update(companyInvitations)
        .set(set)
        .where(and(eq(companyInvitations.companyId, cid), eq(companyInvitations.id, id)))
        .returning(invitationColumns);
      return rows[0] ?? null;
    },

    async recordAudit(event: AuditEventInput) {
      await tx
        .insert(auditEvents)
        .values({ ...prepareAuditEvent(event), companyId: cid, actorUserId: ctx.userId });
    },
  };
}

interface PlatformRow extends Record<string, unknown> {
  id: string;
  name: string;
  slug: string;
  status: CompanyStatus;
  timezone: string;
  member_count: number;
  created_at: string;
}

const toPlatformCompany = (r: PlatformRow): PlatformCompanyRecord => ({
  id: r.id,
  name: r.name,
  slug: r.slug,
  status: r.status,
  timezone: r.timezone,
  memberCount: Number(r.member_count),
  createdAt: iso(r.created_at),
});

function userScope(tx: Executor, user: UserContext): UserScope {
  return {
    user,

    async upsertOwnProfile({ email, fullName }) {
      // Explicit column list: app_api may insert only (id, email, full_name). See insertInvitation.
      await tx.execute(
        sql`insert into public.user_profiles (id, email, full_name)
            values (${user.userId}::uuid, ${email.toLowerCase()}, ${fullName ?? null})
            on conflict (id) do update
              set email = excluded.email,
                  full_name = coalesce(public.user_profiles.full_name, excluded.full_name)`,
      );
    },

    async listMyMemberships() {
      const rows = await rawRows<{
        membership_id: string;
        role: CompanyRole;
        company_id: string;
        company_name: string;
        company_slug: string;
        company_status: CompanyStatus;
        company_timezone: string;
      }>(tx, sql`select * from app.my_memberships()`);
      return rows.map((r) => ({
        membershipId: r.membership_id,
        role: r.role,
        company: {
          id: r.company_id,
          name: r.company_name,
          slug: r.company_slug,
          status: r.company_status,
          timezone: r.company_timezone,
        },
      }));
    },

    async isPlatformAdmin() {
      const rows = await rawRows<{ ok: boolean }>(tx, sql`select app.is_platform_admin() as ok`);
      return rows[0]?.ok === true;
    },

    async acceptInvitation({ invitationId, email, fullName, requestId }) {
      const rows = await guard(
        rawRows<{ company_id: string; membership_id: string; outcome: AcceptOutcome }>(
          tx,
          sql`select * from app.accept_invitation(${invitationId}::uuid, ${email}, ${fullName}, ${requestId})`,
        ),
      );
      const r = rows[0];
      if (!r) throw new AppError("RESOURCE_NOT_FOUND", "The requested resource was not found.");
      return { companyId: r.company_id, membershipId: r.membership_id, outcome: r.outcome };
    },

    async previewInvitation(invitationId) {
      const rows = await guard(
        rawRows<{
          invitation_id: string;
          company_name: string;
          role: InvitationPreviewRecord["role"];
          status: InvitationPreviewRecord["status"];
          expires_at: string;
          accepted_by_me: boolean;
          already_member: boolean;
        }>(
          tx,
          sql`select invitation_id, company_name, role, status, to_jsonb(expires_at) #>> '{}' as expires_at,
                     accepted_by_me, already_member
              from app.invitation_preview(${invitationId}::uuid)`,
        ),
      );
      const r = rows[0];
      if (!r) throw new AppError("RESOURCE_NOT_FOUND", "The requested resource was not found.");
      return {
        invitationId: r.invitation_id,
        companyName: r.company_name,
        role: r.role,
        status: r.status,
        expiresAt: iso(r.expires_at),
        acceptedByMe: r.accepted_by_me === true,
        alreadyMember: r.already_member === true,
      };
    },

    async recordAudit(event) {
      await tx
        .insert(auditEvents)
        .values({ ...prepareAuditEvent(event), companyId: null, actorUserId: user.userId });
    },

    async platformListCompanies(requestId) {
      const rows = await guard(
        rawRows<PlatformRow>(
          tx,
          sql`select id, name, slug, status, timezone, member_count, to_jsonb(created_at) #>> '{}' as created_at
              from app.platform_list_companies(${requestId})`,
        ),
      );
      return rows.map(toPlatformCompany);
    },

    async platformCreateCompany(input) {
      const rows = await guard(
        rawRows<{ company_id: string; invitation_id: string; created_at: string }>(
          tx,
          sql`select company_id, invitation_id, to_jsonb(created_at) #>> '{}' as created_at from app.platform_create_company(
                ${input.name}, ${input.slug}, ${input.timezone}, ${input.firstAdminEmail},
                make_interval(hours => ${input.inviteTtlHours}::int), ${input.requestId})`,
        ),
      );
      const r = rows[0];
      if (!r) throw new Error("platform_create_company returned no row");
      return { companyId: r.company_id, invitationId: r.invitation_id, createdAt: iso(r.created_at) };
    },

    async platformSetCompanyStatus({ companyId, status, reason, requestId }) {
      const rows = await guard(
        rawRows<PlatformRow>(
          tx,
          sql`select id, name, slug, status, timezone, member_count, to_jsonb(created_at) #>> '{}' as created_at
              from app.platform_set_company_status(${companyId}::uuid, ${status}, ${reason}, ${requestId})`,
        ),
      );
      const r = rows[0];
      if (!r) throw new AppError("RESOURCE_NOT_FOUND", "The requested resource was not found.");
      return toPlatformCompany(r);
    },
  };
}

/** Postgres-backed store. All access goes through withTenant/withUser (SET LOCAL ROLE app_api + context). */
export class PgDataStore implements DataStore {
  constructor(private readonly database: Database) {}

  asUser<T>(user: UserContext, fn: (scope: UserScope) => Promise<T>): Promise<T> {
    return guard(withUser(this.database, user, (tx) => fn(userScope(tx, user))));
  }

  asTenant<T>(ctx: TenantContext, fn: (scope: TenantScope) => Promise<T>): Promise<T> {
    return guard(withTenant(this.database, ctx, (tx) => fn(tenantScope(tx, ctx))));
  }
}
