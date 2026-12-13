import { z } from "zod";
import { companyRoleSchema } from "./roles";

/**
 * Request/response contracts for M2 auth, workspace, membership and platform routes (Technical Spec §7).
 * Request schemas are .strict(): unknown keys (e.g. a client-sent company_id) are rejected, never silently trusted.
 */

/** Header a multi-company user sends to choose a workspace. The server checks it against their own memberships. */
export const COMPANY_SELECTION_HEADER = "x-company-id";

export const COMPANY_STATUSES = ["trial", "active", "suspended", "cancelled"] as const;
export const companyStatusSchema = z.enum(COMPANY_STATUSES);
export type CompanyStatus = z.infer<typeof companyStatusSchema>;

/** Statuses that block all tenant routes (/me still works). */
export const BLOCKED_COMPANY_STATUSES: readonly CompanyStatus[] = ["suspended", "cancelled"];

export const MEMBERSHIP_STATUSES = ["active", "deactivated"] as const;
export const membershipStatusSchema = z.enum(MEMBERSHIP_STATUSES);

export const INVITATION_STATUSES = ["pending", "accepted", "revoked", "expired"] as const;
export const invitationStatusSchema = z.enum(INVITATION_STATUSES);

const timezoneSchema = z.string().min(1).max(64);
const companyNameSchema = z.string().trim().min(2).max(120);
const slugSchema = z
  .string()
  .trim()
  .min(2)
  .max(60)
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, "Lowercase letters, numbers and single hyphens only.");

// ── Responses ────────────────────────────────────────────────────────────────

export const companySummarySchema = z.object({
  id: z.uuid(),
  name: z.string(),
  slug: z.string(),
  status: companyStatusSchema,
  timezone: z.string(),
});
export type CompanySummary = z.infer<typeof companySummarySchema>;

export const meResponseSchema = z.object({
  user: z.object({ id: z.uuid(), email: z.string(), fullName: z.string().nullable() }),
  isPlatformAdmin: z.boolean(),
  memberships: z.array(
    z.object({
      membershipId: z.uuid(),
      role: companyRoleSchema,
      company: companySummarySchema,
    }),
  ),
});
export type MeResponse = z.infer<typeof meResponseSchema>;

export const companyResponseSchema = companySummarySchema.extend({
  planCode: z.string().nullable(),
  hrManagersCanInvite: z.boolean(),
  /** M6: email HR and employees about HR requests (company admins change it). */
  hrRequestEmails: z.boolean(),
});
export type CompanyResponse = z.infer<typeof companyResponseSchema>;

export const memberSchema = z.object({
  membershipId: z.uuid(),
  userId: z.uuid(),
  fullName: z.string().nullable(),
  email: z.string(),
  role: companyRoleSchema,
  status: membershipStatusSchema,
  createdAt: z.string(),
});
export type Member = z.infer<typeof memberSchema>;
export const membersResponseSchema = z.object({ members: z.array(memberSchema) });

export const invitationSchema = z.object({
  id: z.uuid(),
  email: z.string(),
  role: companyRoleSchema,
  status: invitationStatusSchema,
  expiresAt: z.string(),
  createdAt: z.string(),
});
export type Invitation = z.infer<typeof invitationSchema>;

// ── Requests ─────────────────────────────────────────────────────────────────

export const updateCompanyRequestSchema = z
  .object({
    name: companyNameSchema.optional(),
    timezone: timezoneSchema.optional(),
    hrManagersCanInvite: z.boolean().optional(),
    hrRequestEmails: z.boolean().optional(),
  })
  .strict()
  .refine((v) => Object.keys(v).length > 0, "Provide at least one field.");
export type UpdateCompanyRequest = z.infer<typeof updateCompanyRequestSchema>;

export const createInvitationRequestSchema = z
  .object({
    email: z
      .email()
      .max(254)
      .transform((e) => e.toLowerCase()),
    role: companyRoleSchema,
  })
  .strict();
export type CreateInvitationRequest = z.infer<typeof createInvitationRequestSchema>;

/**
 * The ONLY input to accepting an invitation. `.strict()` rejects anything else (role, companyId…): the role
 * and company always come from the invitation row on the server.
 */
export const acceptInvitationRequestSchema = z.object({ invitationId: z.uuid() }).strict();

export const ACCEPT_OUTCOMES = ["created", "reactivated", "already_member", "already_accepted"] as const;
export const acceptInvitationResponseSchema = z.object({
  companyId: z.uuid(),
  membershipId: z.uuid(),
  outcome: z.enum(ACCEPT_OUTCOMES),
});
export type AcceptInvitationResponse = z.infer<typeof acceptInvitationResponseSchema>;

/**
 * What the accept page shows. `status` is the effective state: `expired` also covers a pending invitation
 * past its expiry, and `unavailable` means the company is suspended or cancelled.
 */
export const INVITATION_PREVIEW_STATUSES = [
  "pending",
  "accepted",
  "revoked",
  "expired",
  "unavailable",
] as const;
export const invitationPreviewStatusSchema = z.enum(INVITATION_PREVIEW_STATUSES);
export type InvitationPreviewStatus = z.infer<typeof invitationPreviewStatusSchema>;

export const invitationPreviewSchema = z.object({
  invitationId: z.uuid(),
  companyName: z.string(),
  role: companyRoleSchema,
  status: invitationPreviewStatusSchema,
  expiresAt: z.string(),
  /** This invitation was already accepted by the caller (re-opening the link is harmless). */
  acceptedByMe: z.boolean(),
  /** The caller is already an active member of the company (accepting won't change their role). */
  alreadyMember: z.boolean(),
});
export type InvitationPreview = z.infer<typeof invitationPreviewSchema>;

export const updateMemberRequestSchema = z
  .object({
    role: companyRoleSchema.optional(),
    status: membershipStatusSchema.optional(),
  })
  .strict()
  .refine((v) => v.role !== undefined || v.status !== undefined, "Provide role or status.");
export type UpdateMemberRequest = z.infer<typeof updateMemberRequestSchema>;

// ── Platform (OwenTech) ──────────────────────────────────────────────────────

export const createCompanyRequestSchema = z
  .object({
    name: companyNameSchema,
    slug: slugSchema,
    timezone: timezoneSchema.default("Africa/Johannesburg"),
    firstAdminEmail: z
      .email()
      .max(254)
      .transform((e) => e.toLowerCase()),
  })
  .strict();
export type CreateCompanyRequest = z.infer<typeof createCompanyRequestSchema>;

export const platformCompanySchema = companySummarySchema.extend({
  memberCount: z.number().int().nonnegative(),
  createdAt: z.string(),
});
export const platformCompaniesResponseSchema = z.object({ companies: z.array(platformCompanySchema) });

export const suspendCompanyRequestSchema = z.object({ reason: z.string().trim().min(3).max(200) }).strict();
