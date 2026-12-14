import { z } from "zod";

/**
 * Company roles (Technical Spec §5 company_memberships.role).
 * Platform owner is NOT a company role: it lives in the server-only `platform_admins` table.
 */
export const COMPANY_ROLES = ["company_admin", "hr_manager", "line_manager", "employee"] as const;
export const companyRoleSchema = z.enum(COMPANY_ROLES);
export type CompanyRole = z.infer<typeof companyRoleSchema>;

/** Higher number = more authority. Used only to stop people granting more than they hold. */
export const ROLE_RANK: Record<CompanyRole, number> = {
  company_admin: 4,
  hr_manager: 3,
  line_manager: 2,
  employee: 1,
};

/**
 * Capabilities a company role can hold (Technical Spec §6 role table, M2 subset).
 * Later milestones add capabilities here — this is the single source of truth for RBAC.
 */
export const PERMISSIONS = [
  "company.read",
  "company.update",
  "members.read",
  "members.update",
  "invitations.create",
  "invitations.revoke",
  // M3: HR knowledge base (spec §6 "Upload/manage HR documents": company admin + HR manager).
  "knowledge.read",
  "knowledge.manage",
  // M5: the HR assistant (every company role; each person sees only their own conversations).
  "assistant.use",
  // M6: HR requests. Everyone can raise and follow their own; company admins and HR managers see and handle
  // every request in the company (spec §6 "View/assign HR requests").
  "requests.create",
  "requests.manage",
  // M7: the company usage dashboard (PRD §5.5: company admins and HR managers).
  "usage.read",
] as const;
export type Permission = (typeof PERMISSIONS)[number];

export const ROLE_PERMISSIONS: Record<CompanyRole, readonly Permission[]> = {
  company_admin: [
    "company.read",
    "company.update",
    "members.read",
    "members.update",
    "invitations.create",
    "invitations.revoke",
    "knowledge.read",
    "knowledge.manage",
    "assistant.use",
    "requests.create",
    "requests.manage",
    "usage.read",
  ],
  // "Limited/invite if configured" — the per-company setting is checked in canInviteRole().
  hr_manager: [
    "company.read",
    "members.read",
    "invitations.create",
    "invitations.revoke",
    "knowledge.read",
    "knowledge.manage",
    "assistant.use",
    "requests.create",
    "requests.manage",
    "usage.read",
  ],
  line_manager: ["company.read", "assistant.use", "requests.create"],
  employee: ["company.read", "assistant.use", "requests.create"],
};

export function hasPermission(role: CompanyRole, permission: Permission): boolean {
  return ROLE_PERMISSIONS[role].includes(permission);
}

/** Roles an HR manager may invite when the company allows it (plan §9 item 4). */
const HR_MANAGER_INVITABLE: readonly CompanyRole[] = ["line_manager", "employee"];

export interface InvitePolicy {
  hrManagersCanInvite: boolean;
}

/** Can `inviter` invite someone into `target` role? Never more authority than the inviter holds. */
export function canInviteRole(inviter: CompanyRole, target: CompanyRole, policy: InvitePolicy): boolean {
  if (!hasPermission(inviter, "invitations.create")) return false;
  if (inviter === "company_admin") return true;
  if (inviter === "hr_manager") return policy.hrManagersCanInvite && HR_MANAGER_INVITABLE.includes(target);
  return false;
}

/** Only company admins change roles; they may assign any company role (last-admin rule is enforced server-side). */
export function canAssignRole(actor: CompanyRole, target: CompanyRole): boolean {
  return hasPermission(actor, "members.update") && ROLE_RANK[target] <= ROLE_RANK[actor];
}
