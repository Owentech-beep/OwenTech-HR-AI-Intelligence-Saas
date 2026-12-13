import { randomUUID } from "node:crypto";
import type { CompanyRole, CompanyStatus } from "@owentech/shared";
import { prepareAuditEvent } from "../../src/audit/audit";
import { AppError } from "../../src/lib/app-error";
import type {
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
} from "../../src/tenancy/types";

/**
 * In-memory DataStore for route tests. Mirrors the Postgres behaviour that matters for authorisation:
 * every tenant method filters by ctx.companyId, identity-level methods see only the caller's own rows,
 * platform methods require platform_admins, and a thrown error rolls the whole "transaction" back.
 */
interface Company extends CompanyRecord {
  createdAt: Date;
}
interface Membership {
  id: string;
  companyId: string;
  userId: string;
  role: CompanyRole;
  status: "active" | "deactivated";
  createdAt: Date;
}
interface Invitation extends InvitationRecord {
  companyId: string;
  invitedBy: string | null;
  acceptedBy: string | null;
}
export interface AuditRow {
  companyId: string | null;
  actorUserId: string | null;
  action: string;
  targetType: string | null;
  targetId: string | null;
  metadataJson: Record<string, unknown>;
}
interface State {
  companies: Company[];
  profiles: { id: string; email: string; fullName: string | null }[];
  memberships: Membership[];
  invitations: Invitation[];
  platformAdmins: string[];
  audit: AuditRow[];
  /** Stand-in for Supabase's auth.users: the email Auth knows and whether it has been confirmed. */
  authUsers: { id: string; email: string; confirmed: boolean }[];
}

const notFound = () => new AppError("RESOURCE_NOT_FOUND", "The requested resource was not found.");

export class FakeDataStore implements DataStore {
  state: State = {
    companies: [],
    profiles: [],
    memberships: [],
    invitations: [],
    platformAdmins: [],
    audit: [],
    authUsers: [],
  };

  // ── Seeding helpers (tests only) ──
  addCompany(c: Partial<Company> & { name: string }): Company {
    const company: Company = {
      id: c.id ?? randomUUID(),
      name: c.name,
      slug: c.slug ?? c.name.toLowerCase().replace(/[^a-z0-9]+/g, "-"),
      status: c.status ?? "active",
      timezone: c.timezone ?? "Africa/Johannesburg",
      planCode: c.planCode ?? null,
      hrManagersCanInvite: c.hrManagersCanInvite ?? true,
      hrRequestEmails: c.hrRequestEmails ?? true,
      createdAt: new Date(),
    };
    this.state.companies.push(company);
    return company;
  }
  addUser(email: string, fullName: string | null = null, { confirmed = true } = {}) {
    const p = { id: randomUUID(), email: email.toLowerCase(), fullName };
    this.state.profiles.push(p);
    this.state.authUsers.push({ id: p.id, email: p.email, confirmed });
    return p;
  }
  /** Supabase Auth only (no profile yet), like someone who signed in but never called /me. */
  addAuthUser(email: string, { confirmed = true } = {}) {
    const u = { id: randomUUID(), email: email.toLowerCase(), confirmed };
    this.state.authUsers.push(u);
    return { id: u.id, email: u.email };
  }
  /** Mirrors 0006/0008: the caller's CONFIRMED email from auth.users, never the token's claim. */
  confirmedEmail(userId: string): string | null {
    const u = this.state.authUsers.find((x) => x.id === userId);
    return u && u.confirmed ? u.email : null;
  }
  addMembership(
    companyId: string,
    userId: string,
    role: CompanyRole,
    status: Membership["status"] = "active",
  ) {
    const m: Membership = { id: randomUUID(), companyId, userId, role, status, createdAt: new Date() };
    this.state.memberships.push(m);
    return m;
  }
  addInvitation(companyId: string, email: string, role: CompanyRole, extra: Partial<Invitation> = {}) {
    const inv: Invitation = {
      id: randomUUID(),
      companyId,
      email: email.toLowerCase(),
      role,
      status: "pending",
      expiresAt: new Date(Date.now() + 86_400_000),
      lastSentAt: null,
      createdAt: new Date(),
      invitedBy: null,
      acceptedBy: null,
      ...extra,
    };
    this.state.invitations.push(inv);
    return inv;
  }
  setCompanyStatus(companyId: string, status: CompanyStatus) {
    const c = this.state.companies.find((x) => x.id === companyId);
    if (c) c.status = status;
  }

  private async tx<T>(fn: () => Promise<T>): Promise<T> {
    const snapshot = structuredClone(this.state);
    try {
      return await fn();
    } catch (err) {
      this.state = snapshot;
      throw err;
    }
  }

  private member(m: Membership): MemberRecord {
    const p = this.state.profiles.find((x) => x.id === m.userId)!;
    return {
      membershipId: m.id,
      userId: m.userId,
      fullName: p.fullName,
      email: p.email,
      role: m.role,
      status: m.status,
      createdAt: m.createdAt,
    };
  }

  private platformCompany(c: Company): PlatformCompanyRecord {
    return {
      id: c.id,
      name: c.name,
      slug: c.slug,
      status: c.status,
      timezone: c.timezone,
      memberCount: this.state.memberships.filter((m) => m.companyId === c.id && m.status === "active").length,
      createdAt: c.createdAt,
    };
  }

  private requirePlatform(userId: string) {
    if (!this.state.platformAdmins.includes(userId)) {
      throw new AppError("FORBIDDEN", "You do not have access to this resource.");
    }
  }

  asUser<T>(user: UserContext, fn: (scope: UserScope) => Promise<T>): Promise<T> {
    // eslint-disable-next-line @typescript-eslint/no-this-alias -- scope objects below need the store instance
    const self = this;
    const uid = user.userId;
    const scope: UserScope = {
      user,
      async upsertOwnProfile({ email, fullName }) {
        const p = self.state.profiles.find((x) => x.id === uid);
        if (p) p.email = email.toLowerCase();
        else self.state.profiles.push({ id: uid, email: email.toLowerCase(), fullName });
      },
      async listMyMemberships() {
        return self.state.memberships
          .filter((m) => m.userId === uid && m.status === "active")
          .map((m) => {
            const c = self.state.companies.find((x) => x.id === m.companyId)!;
            return {
              membershipId: m.id,
              role: m.role,
              company: { id: c.id, name: c.name, slug: c.slug, status: c.status, timezone: c.timezone },
            };
          });
      },
      async isPlatformAdmin() {
        return self.state.platformAdmins.includes(uid);
      },
      async acceptInvitation({ invitationId, fullName }) {
        const inv = self.state.invitations.find((i) => i.id === invitationId);
        if (!inv) throw notFound();
        if (inv.status === "accepted" && inv.acceptedBy === uid) {
          const m = self.state.memberships.find((x) => x.companyId === inv.companyId && x.userId === uid)!;
          return { companyId: inv.companyId, membershipId: m.id, outcome: "already_accepted" as const };
        }
        if (inv.status !== "pending" || inv.expiresAt <= new Date()) throw notFound();
        const company = self.state.companies.find((c) => c.id === inv.companyId);
        if (!company || !["trial", "active"].includes(company.status)) throw notFound();
        const email = self.confirmedEmail(uid);
        if (!email || inv.email !== email) {
          throw new AppError("FORBIDDEN", "This invitation was sent to a different email address.");
        }
        await scope.upsertOwnProfile({ email, fullName });
        let m = self.state.memberships.find((x) => x.companyId === inv.companyId && x.userId === uid);
        let outcome: "created" | "reactivated" | "already_member";
        if (!m) {
          m = self.addMembership(inv.companyId, uid, inv.role);
          outcome = "created";
        } else if (m.status === "deactivated") {
          m.status = "active";
          m.role = inv.role;
          outcome = "reactivated";
        } else outcome = "already_member";
        inv.status = "accepted";
        inv.acceptedBy = uid;
        self.state.audit.push({
          companyId: inv.companyId,
          actorUserId: uid,
          action: "invitation.accepted",
          targetType: "membership",
          targetId: m.id,
          metadataJson: { invitationId: inv.id, role: m.role, outcome },
        });
        return { companyId: inv.companyId, membershipId: m.id, outcome };
      },
      async previewInvitation(invitationId): Promise<InvitationPreviewRecord> {
        const inv = self.state.invitations.find((i) => i.id === invitationId);
        if (!inv) throw notFound();
        const email = self.confirmedEmail(uid);
        if (!email || inv.email !== email) {
          throw new AppError("FORBIDDEN", "This invitation was sent to a different email address.");
        }
        const company = self.state.companies.find((c) => c.id === inv.companyId)!;
        const status: InvitationPreviewRecord["status"] =
          inv.status === "accepted" || inv.status === "revoked"
            ? inv.status
            : inv.status === "expired" || inv.expiresAt <= new Date()
              ? "expired"
              : ["trial", "active"].includes(company.status)
                ? "pending"
                : "unavailable";
        return {
          invitationId: inv.id,
          companyName: company.name,
          role: inv.role,
          status,
          expiresAt: inv.expiresAt,
          acceptedByMe: inv.acceptedBy === uid,
          alreadyMember: self.state.memberships.some(
            (m) => m.companyId === inv.companyId && m.userId === uid && m.status === "active",
          ),
        };
      },
      async recordAudit(event) {
        self.state.audit.push({ ...prepareAuditEvent(event), companyId: null, actorUserId: uid });
      },
      async platformListCompanies() {
        self.requirePlatform(uid);
        self.state.audit.push({
          companyId: null,
          actorUserId: uid,
          action: "platform.companies_listed",
          targetType: "company",
          targetId: null,
          metadataJson: {},
        });
        return self.state.companies.map((c) => self.platformCompany(c));
      },
      async platformCreateCompany(input) {
        self.requirePlatform(uid);
        if (self.state.companies.some((c) => c.slug === input.slug)) {
          throw new AppError("CONFLICT", "A record with these details already exists.");
        }
        const c = self.addCompany({
          name: input.name,
          slug: input.slug,
          timezone: input.timezone,
          status: "trial",
        });
        const inv = self.addInvitation(c.id, input.firstAdminEmail, "company_admin", { invitedBy: uid });
        self.state.audit.push(
          {
            companyId: c.id,
            actorUserId: uid,
            action: "company.created",
            targetType: "company",
            targetId: c.id,
            metadataJson: { slug: c.slug },
          },
          {
            companyId: c.id,
            actorUserId: uid,
            action: "invitation.created",
            targetType: "invitation",
            targetId: inv.id,
            metadataJson: { role: "company_admin", byPlatformAdmin: true },
          },
        );
        return { companyId: c.id, invitationId: inv.id, createdAt: c.createdAt };
      },
      async platformSetCompanyStatus({ companyId, status, reason }) {
        self.requirePlatform(uid);
        const c = self.state.companies.find((x) => x.id === companyId);
        if (!c) throw notFound();
        const ok = status === "suspended" ? ["trial", "active"].includes(c.status) : c.status === "suspended";
        if (!ok)
          throw new AppError("CONFLICT", "The company cannot move to that status from its current status.");
        const from = c.status;
        c.status = status;
        self.state.audit.push({
          companyId,
          actorUserId: uid,
          action: status === "suspended" ? "company.suspended" : "company.reactivated",
          targetType: "company",
          targetId: companyId,
          metadataJson: { fromStatus: from, reason: reason ?? "" },
        });
        return self.platformCompany(c);
      },
    };
    return this.tx(() => fn(scope));
  }

  asTenant<T>(ctx: TenantContext, fn: (scope: TenantScope) => Promise<T>): Promise<T> {
    // eslint-disable-next-line @typescript-eslint/no-this-alias -- scope objects below need the store instance
    const self = this;
    const cid = ctx.companyId;
    const company = () => self.state.companies.find((c) => c.id === cid) ?? null;
    const membersOf = () => self.state.memberships.filter((m) => m.companyId === cid);
    const invitationsOf = () => self.state.invitations.filter((i) => i.companyId === cid);
    const scope: TenantScope = {
      ctx,
      async getCompany() {
        const c = company();
        return c ? { ...c } : null;
      },
      async updateCompany(patch) {
        const c = company();
        if (!c) return null;
        Object.assign(c, Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined)));
        return { ...c };
      },
      async listMembers() {
        return membersOf().map((m) => self.member(m));
      },
      async lockActiveAdminIds() {
        return membersOf()
          .filter((m) => m.role === "company_admin" && m.status === "active")
          .map((m) => m.id)
          .sort();
      },
      async getMemberForUpdate(id) {
        const m = membersOf().find((x) => x.id === id);
        return m ? self.member(m) : null;
      },
      async updateMember(id, patch) {
        const m = membersOf().find((x) => x.id === id);
        if (!m) return null;
        if (patch.role) m.role = patch.role;
        if (patch.status) m.status = patch.status;
        return self.member(m);
      },
      async hasActiveMemberWithEmail(email) {
        return membersOf().some(
          (m) => m.status === "active" && self.state.profiles.find((p) => p.id === m.userId)?.email === email,
        );
      },
      async findPendingInvitationForUpdate(email) {
        return invitationsOf().find((i) => i.email === email && i.status === "pending") ?? null;
      },
      async getInvitationForUpdate(id) {
        return invitationsOf().find((i) => i.id === id) ?? null;
      },
      async insertInvitation(input) {
        return self.addInvitation(cid, input.email, input.role, {
          expiresAt: input.expiresAt,
          invitedBy: ctx.userId,
        });
      },
      async updateInvitation(id, patch) {
        const inv = invitationsOf().find((i) => i.id === id);
        if (!inv) return null;
        if (patch.role) inv.role = patch.role;
        if (patch.status) inv.status = patch.status;
        if (patch.expiresAt) inv.expiresAt = patch.expiresAt;
        if (patch.lastSentAt) inv.lastSentAt = patch.lastSentAt;
        return { ...inv };
      },
      async recordAudit(event) {
        self.state.audit.push({ ...prepareAuditEvent(event), companyId: cid, actorUserId: ctx.userId });
      },
    };
    return this.tx(() => fn(scope));
  }
}
