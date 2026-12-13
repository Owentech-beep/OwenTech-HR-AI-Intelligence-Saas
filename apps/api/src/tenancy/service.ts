import {
  canAssignRole,
  canInviteRole,
  type CompanyResponse,
  type CompanyRole,
  type CreateCompanyRequest,
  type CreateInvitationRequest,
  type Invitation,
  type InvitationPreview,
  type Member,
  type MeResponse,
  type UpdateCompanyRequest,
  type UpdateMemberRequest,
} from "@owentech/shared";
import { AppError } from "../lib/app-error";
import type { Logger } from "../lib/logger";
import type { InviteMailer } from "../auth/invite-mailer";
import type {
  AuthUser,
  CompanyRecord,
  DataStore,
  InvitationRecord,
  MemberRecord,
  PlatformCompanyRecord,
  TenantContext,
} from "./types";

export interface TenancyConfig {
  inviteTtlHours: number;
  inviteResendCooldownMinutes: number;
}

export interface TenancyServiceDeps {
  store: DataStore;
  mailer: InviteMailer;
  logger: Logger;
  config: TenancyConfig;
  now?: () => Date;
}

const notFound = () => new AppError("RESOURCE_NOT_FOUND", "The requested resource was not found.");

export const toCompanyResponse = (c: CompanyRecord): CompanyResponse => ({
  id: c.id,
  name: c.name,
  slug: c.slug,
  status: c.status,
  timezone: c.timezone,
  planCode: c.planCode,
  hrManagersCanInvite: c.hrManagersCanInvite,
  hrRequestEmails: c.hrRequestEmails,
});

export const toMember = (m: MemberRecord): Member => ({
  membershipId: m.membershipId,
  userId: m.userId,
  fullName: m.fullName,
  email: m.email,
  role: m.role,
  status: m.status,
  createdAt: m.createdAt.toISOString(),
});

export const toInvitation = (i: InvitationRecord): Invitation => ({
  id: i.id,
  email: i.email,
  role: i.role,
  status: i.status,
  expiresAt: i.expiresAt.toISOString(),
  createdAt: i.createdAt.toISOString(),
});

export const toPlatformCompany = (c: PlatformCompanyRecord) => ({
  id: c.id,
  name: c.name,
  slug: c.slug,
  status: c.status,
  timezone: c.timezone,
  memberCount: c.memberCount,
  createdAt: c.createdAt.toISOString(),
});

export function isValidTimezone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat("en-ZA", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

/** Would this change remove the last active company admin? Pure so it can be unit-tested. */
export function wouldRemoveLastAdmin(
  target: Pick<MemberRecord, "membershipId" | "role" | "status">,
  patch: UpdateMemberRequest,
  activeAdminIds: readonly string[],
): boolean {
  const isActiveAdmin = target.role === "company_admin" && target.status === "active";
  if (!isActiveAdmin) return false;
  const staysAdmin =
    (patch.role ?? target.role) === "company_admin" && (patch.status ?? target.status) === "active";
  if (staysAdmin) return false;
  const remaining = activeAdminIds.filter((id) => id !== target.membershipId);
  return remaining.length === 0;
}

export function createTenancyService(deps: TenancyServiceDeps) {
  const { store, mailer, logger, config } = deps;
  const now = deps.now ?? (() => new Date());

  async function deliverInvite(
    ctx: TenantContext | null,
    invitationId: string,
    email: string,
    requestId: string,
  ) {
    try {
      await mailer.sendInvite({ email, invitationId });
    } catch (err) {
      logger.error({ requestId, err: (err as Error).name }, "invitation email failed");
      throw new AppError(
        "SERVICE_UNAVAILABLE",
        "The invitation was saved but the email could not be sent. Try again shortly.",
      );
    }
    if (ctx) {
      await store.asTenant(ctx, (s) => s.updateInvitation(invitationId, { lastSentAt: now() }));
    }
  }

  return {
    async getMe(user: AuthUser): Promise<MeResponse> {
      return store.asUser({ userId: user.userId }, async (s) => {
        if (user.email) await s.upsertOwnProfile({ email: user.email, fullName: user.fullName });
        const memberships = await s.listMyMemberships();
        const isPlatformAdmin = await s.isPlatformAdmin();
        return {
          user: { id: user.userId, email: user.email ?? "", fullName: user.fullName },
          isPlatformAdmin,
          memberships: memberships.map((m) => ({
            membershipId: m.membershipId,
            role: m.role,
            company: m.company,
          })),
        };
      });
    },

    async getCompany(ctx: TenantContext): Promise<CompanyResponse> {
      const company = await store.asTenant(ctx, (s) => s.getCompany());
      if (!company) throw notFound();
      return toCompanyResponse(company);
    },

    async updateCompany(ctx: TenantContext, patch: UpdateCompanyRequest, requestId: string) {
      if (patch.timezone !== undefined && !isValidTimezone(patch.timezone)) {
        throw new AppError("VALIDATION_FAILED", "The timezone is not recognised.");
      }
      const company = await store.asTenant(ctx, async (s) => {
        const updated = await s.updateCompany(patch);
        if (!updated) throw notFound();
        await s.recordAudit({
          action: "company.updated",
          targetType: "company",
          targetId: ctx.companyId,
          metadata: { fields: Object.keys(patch) },
          requestId,
        });
        return updated;
      });
      return toCompanyResponse(company);
    },

    async listMembers(ctx: TenantContext) {
      const members = await store.asTenant(ctx, (s) => s.listMembers());
      return { members: members.map(toMember) };
    },

    async updateMember(
      ctx: TenantContext,
      membershipId: string,
      patch: UpdateMemberRequest,
      requestId: string,
    ) {
      if (patch.role !== undefined && !canAssignRole(ctx.role, patch.role)) {
        throw new AppError("FORBIDDEN", "You cannot assign that role.");
      }
      const member = await store.asTenant(ctx, async (s) => {
        // Lock admins first (stable id order), then the target, so concurrent demotions serialise
        // instead of both seeing "another admin remains".
        const adminIds = await s.lockActiveAdminIds();
        const target = await s.getMemberForUpdate(membershipId);
        if (!target) throw notFound();
        if (wouldRemoveLastAdmin(target, patch, adminIds)) {
          throw new AppError("LAST_ADMIN", "A company needs at least one active company admin.");
        }
        const updated = await s.updateMember(membershipId, patch);
        if (!updated) throw notFound();

        if (patch.role !== undefined && patch.role !== target.role) {
          await s.recordAudit({
            action: "membership.role_changed",
            targetType: "membership",
            targetId: membershipId,
            metadata: { fromRole: target.role, toRole: patch.role },
            requestId,
          });
        }
        if (patch.status !== undefined && patch.status !== target.status) {
          await s.recordAudit({
            action: patch.status === "deactivated" ? "membership.deactivated" : "membership.reactivated",
            targetType: "membership",
            targetId: membershipId,
            metadata: { role: updated.role },
            requestId,
          });
        }
        return updated;
      });
      return toMember(member);
    },

    /** Returns `created: false` for an idempotent re-invite of a pending invitation. */
    async createInvitation(ctx: TenantContext, input: CreateInvitationRequest, requestId: string) {
      const email = input.email.toLowerCase();
      const result = await store.asTenant(ctx, async (s) => {
        const company = await s.getCompany();
        if (!company) throw notFound();
        if (!canInviteRole(ctx.role, input.role, { hrManagersCanInvite: company.hrManagersCanInvite })) {
          throw new AppError("FORBIDDEN", "You cannot invite someone with that role.");
        }
        if (await s.hasActiveMemberWithEmail(email)) {
          throw new AppError("ALREADY_MEMBER", "That person is already an active member of this company.");
        }

        const t = now();
        const expiresAt = new Date(t.getTime() + config.inviteTtlHours * 3_600_000);
        const existing = await s.findPendingInvitationForUpdate(email);
        if (existing) {
          if (!canInviteRole(ctx.role, existing.role, { hrManagersCanInvite: company.hrManagersCanInvite })) {
            throw new AppError("FORBIDDEN", "You cannot invite someone with that role.");
          }
          const cooling =
            existing.lastSentAt !== null &&
            t.getTime() - existing.lastSentAt.getTime() < config.inviteResendCooldownMinutes * 60_000 &&
            existing.expiresAt > t;
          const sameRole = existing.role === input.role;
          if (cooling && sameRole) return { invitation: existing, created: false, send: false };
          const refreshed = await s.updateInvitation(existing.id, { role: input.role, expiresAt });
          if (!refreshed) throw notFound();
          await s.recordAudit({
            action: "invitation.resent",
            targetType: "invitation",
            targetId: existing.id,
            metadata: { role: input.role },
            requestId,
          });
          return { invitation: refreshed, created: false, send: !cooling };
        }

        const invitation = await s.insertInvitation({ email, role: input.role, expiresAt });
        await s.recordAudit({
          action: "invitation.created",
          targetType: "invitation",
          targetId: invitation.id,
          metadata: { role: input.role },
          requestId,
        });
        return { invitation, created: true, send: true };
      });

      // Email goes out only after the row is committed; last_sent_at is set only after it succeeds.
      if (result.send) await deliverInvite(ctx, result.invitation.id, email, requestId);
      return { invitation: toInvitation(result.invitation), created: result.created };
    },

    async revokeInvitation(ctx: TenantContext, invitationId: string, requestId: string) {
      await store.asTenant(ctx, async (s) => {
        const inv = await s.getInvitationForUpdate(invitationId);
        if (!inv) throw notFound();
        const company = await s.getCompany();
        if (!company) throw notFound();
        // An HR manager may revoke only invitations they would be allowed to send.
        if (!canInviteRole(ctx.role, inv.role, { hrManagersCanInvite: company.hrManagersCanInvite })) {
          throw new AppError("FORBIDDEN", "You cannot revoke that invitation.");
        }
        if (inv.status !== "pending") {
          throw new AppError("CONFLICT", "Only pending invitations can be revoked.");
        }
        await s.updateInvitation(invitationId, { status: "revoked", revokedAt: now() });
        await s.recordAudit({
          action: "invitation.revoked",
          targetType: "invitation",
          targetId: invitationId,
          metadata: { role: inv.role },
          requestId,
        });
      });
    },

    /** Read-only view for the accept page. Only the invitee (confirmed email) may see it. */
    async previewInvitation(user: AuthUser, invitationId: string): Promise<InvitationPreview> {
      const p = await store.asUser({ userId: user.userId }, (s) => s.previewInvitation(invitationId));
      return {
        invitationId: p.invitationId,
        companyName: p.companyName,
        role: p.role,
        status: p.status,
        expiresAt: p.expiresAt.toISOString(),
        acceptedByMe: p.acceptedByMe,
        alreadyMember: p.alreadyMember,
      };
    },

    /**
     * Joins the invitation's company with the invitation's role. The database checks the caller's CONFIRMED
     * email in Supabase Auth (migration 0006); the token's email claim is passed along but not trusted.
     */
    async acceptInvitation(user: AuthUser, invitationId: string, requestId: string) {
      return store.asUser({ userId: user.userId }, (s) =>
        s.acceptInvitation({ invitationId, email: user.email ?? "", fullName: user.fullName, requestId }),
      );
    },

    // ── Platform owner ──
    async platformListCompanies(user: AuthUser, requestId: string) {
      const companies = await store.asUser({ userId: user.userId }, (s) =>
        s.platformListCompanies(requestId),
      );
      return { companies: companies.map(toPlatformCompany) };
    },

    async platformCreateCompany(user: AuthUser, input: CreateCompanyRequest, requestId: string) {
      if (!isValidTimezone(input.timezone)) {
        throw new AppError("VALIDATION_FAILED", "The timezone is not recognised.");
      }
      const created = await store.asUser({ userId: user.userId }, (s) =>
        s.platformCreateCompany({
          name: input.name,
          slug: input.slug,
          timezone: input.timezone,
          firstAdminEmail: input.firstAdminEmail,
          inviteTtlHours: config.inviteTtlHours,
          requestId,
        }),
      );
      let emailSent = true;
      try {
        await mailer.sendInvite({ email: input.firstAdminEmail, invitationId: created.invitationId });
      } catch (err) {
        emailSent = false;
        logger.error({ requestId, err: (err as Error).name }, "first-admin invitation email failed");
      }
      const company: PlatformCompanyRecord = {
        id: created.companyId,
        name: input.name,
        slug: input.slug,
        status: "trial",
        timezone: input.timezone,
        memberCount: 0,
        createdAt: created.createdAt,
      };
      return { company: toPlatformCompany(company), invitationId: created.invitationId, emailSent };
    },

    async platformSetStatus(
      user: AuthUser,
      companyId: string,
      status: "suspended" | "active",
      reason: string | null,
      requestId: string,
    ) {
      const company = await store.asUser({ userId: user.userId }, (s) =>
        s.platformSetCompanyStatus({ companyId, status, reason, requestId }),
      );
      return toPlatformCompany(company);
    },
  };
}

export type TenancyService = ReturnType<typeof createTenancyService>;
export type { CompanyRole };
