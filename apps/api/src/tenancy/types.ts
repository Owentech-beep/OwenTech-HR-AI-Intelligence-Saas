import type { CompanyRole, CompanyStatus } from "@owentech/shared";
import type { AuditEventInput } from "../audit/audit";

/** Identity from a verified Supabase JWT. Never built from request headers/body. */
export interface AuthUser {
  userId: string;
  email: string | null;
  fullName: string | null;
}

export interface UserContext {
  readonly userId: string;
}

/**
 * Server-derived tenant context (ADR-004). Built only by the tenant middleware from the caller's own
 * active membership; every tenant repository function requires it.
 */
export interface TenantContext {
  readonly companyId: string;
  readonly userId: string;
  readonly role: CompanyRole;
  readonly membershipId: string;
}

export interface CompanyRef {
  id: string;
  name: string;
  slug: string;
  status: CompanyStatus;
  timezone: string;
}

export interface ResolvedMembership {
  membershipId: string;
  role: CompanyRole;
  company: CompanyRef;
}

export interface CompanyRecord extends CompanyRef {
  planCode: string | null;
  hrManagersCanInvite: boolean;
  hrRequestEmails: boolean;
}

export interface MemberRecord {
  membershipId: string;
  userId: string;
  fullName: string | null;
  email: string;
  role: CompanyRole;
  status: "active" | "deactivated";
  createdAt: Date;
}

export interface InvitationRecord {
  id: string;
  email: string;
  role: CompanyRole;
  status: "pending" | "accepted" | "revoked" | "expired";
  expiresAt: Date;
  lastSentAt: Date | null;
  createdAt: Date;
}

export interface PlatformCompanyRecord extends CompanyRef {
  memberCount: number;
  createdAt: Date;
}

export type AcceptOutcome = "created" | "reactivated" | "already_member" | "already_accepted";

export interface InvitationPreviewRecord {
  invitationId: string;
  companyName: string;
  role: CompanyRole;
  status: "pending" | "accepted" | "revoked" | "expired" | "unavailable";
  expiresAt: Date;
  acceptedByMe: boolean;
  alreadyMember: boolean;
}

/** Queries allowed with identity only (no company selected). */
export interface UserScope {
  readonly user: UserContext;
  upsertOwnProfile(profile: { email: string; fullName: string | null }): Promise<void>;
  listMyMemberships(): Promise<ResolvedMembership[]>;
  isPlatformAdmin(): Promise<boolean>;
  acceptInvitation(input: {
    invitationId: string;
    email: string;
    fullName: string | null;
    requestId: string;
  }): Promise<{ companyId: string; membershipId: string; outcome: AcceptOutcome }>;
  /**
   * The invitation as its invitee sees it (read-only). FORBIDDEN unless the caller's confirmed email is the
   * invitation email; RESOURCE_NOT_FOUND for unknown ids.
   */
  previewInvitation(invitationId: string): Promise<InvitationPreviewRecord>;
  /** Platform-wide (company_id null) audit event, e.g. a tenant-mismatch attempt with no resolved company. */
  recordAudit(event: AuditEventInput): Promise<void>;
  platformListCompanies(requestId: string): Promise<PlatformCompanyRecord[]>;
  platformCreateCompany(input: {
    name: string;
    slug: string;
    timezone: string;
    firstAdminEmail: string;
    inviteTtlHours: number;
    requestId: string;
  }): Promise<{ companyId: string; invitationId: string; createdAt: Date }>;
  platformSetCompanyStatus(input: {
    companyId: string;
    status: "suspended" | "active";
    reason: string | null;
    requestId: string;
  }): Promise<PlatformCompanyRecord>;
}

/** Queries scoped to ctx.companyId. Every method filters on company_id in SQL (and RLS enforces it again). */
export interface TenantScope {
  readonly ctx: TenantContext;
  getCompany(): Promise<CompanyRecord | null>;
  updateCompany(patch: {
    name?: string;
    timezone?: string;
    hrManagersCanInvite?: boolean;
    hrRequestEmails?: boolean;
  }): Promise<CompanyRecord | null>;
  listMembers(): Promise<MemberRecord[]>;
  /** Locks (FOR UPDATE, id order) and returns the ids of all active company admins. */
  lockActiveAdminIds(): Promise<string[]>;
  getMemberForUpdate(membershipId: string): Promise<MemberRecord | null>;
  updateMember(
    membershipId: string,
    patch: { role?: CompanyRole; status?: "active" | "deactivated" },
  ): Promise<MemberRecord | null>;
  hasActiveMemberWithEmail(email: string): Promise<boolean>;
  /** Pending invitation for this email, locked FOR UPDATE. */
  findPendingInvitationForUpdate(email: string): Promise<InvitationRecord | null>;
  getInvitationForUpdate(id: string): Promise<InvitationRecord | null>;
  insertInvitation(input: { email: string; role: CompanyRole; expiresAt: Date }): Promise<InvitationRecord>;
  updateInvitation(
    id: string,
    patch: {
      role?: CompanyRole;
      status?: "pending" | "revoked";
      expiresAt?: Date;
      lastSentAt?: Date;
      revokedAt?: Date;
    },
  ): Promise<InvitationRecord | null>;
  recordAudit(event: AuditEventInput): Promise<void>;
}

/** The data layer. Implemented over Postgres (PgDataStore) and in memory for route tests (FakeDataStore). */
export interface DataStore {
  asUser<T>(user: UserContext, fn: (scope: UserScope) => Promise<T>): Promise<T>;
  asTenant<T>(ctx: TenantContext, fn: (scope: TenantScope) => Promise<T>): Promise<T>;
}
