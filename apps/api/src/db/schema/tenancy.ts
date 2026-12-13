import { boolean, integer, jsonb, numeric, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";

/**
 * Typed mirror of database/migrations (the SQL files are the source of truth; ADR-003).
 * Constraints, RLS and grants live in SQL; this file only gives queries their column types.
 */
const ts = (name: string) => timestamp(name, { withTimezone: true, mode: "date" });

export const companies = pgTable("companies", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull(),
  slug: text("slug").notNull(),
  status: text("status", { enum: ["trial", "active", "suspended", "cancelled"] }).notNull(),
  planCode: text("plan_code"),
  planVersion: integer("plan_version"),
  employeeLimit: integer("employee_limit"),
  monthlyAiCreditLimit: integer("monthly_ai_credit_limit"),
  billingStatus: text("billing_status").notNull(),
  timezone: text("timezone").notNull(),
  hrManagersCanInvite: boolean("hr_managers_can_invite").notNull(),
  hrRequestEmails: boolean("hr_request_emails").notNull(),
  createdAt: ts("created_at").notNull().defaultNow(),
  updatedAt: ts("updated_at").notNull().defaultNow(),
});

export const userProfiles = pgTable("user_profiles", {
  id: uuid("id").primaryKey(),
  fullName: text("full_name"),
  email: text("email").notNull(),
  createdAt: ts("created_at").notNull().defaultNow(),
  updatedAt: ts("updated_at").notNull().defaultNow(),
});

export const companyMemberships = pgTable("company_memberships", {
  id: uuid("id").primaryKey().defaultRandom(),
  companyId: uuid("company_id").notNull(),
  userId: uuid("user_id").notNull(),
  role: text("role", { enum: ["company_admin", "hr_manager", "line_manager", "employee"] }).notNull(),
  status: text("status", { enum: ["active", "deactivated"] }).notNull(),
  invitedBy: uuid("invited_by"),
  createdAt: ts("created_at").notNull().defaultNow(),
  updatedAt: ts("updated_at").notNull().defaultNow(),
});

export const companyInvitations = pgTable("company_invitations", {
  id: uuid("id").primaryKey().defaultRandom(),
  companyId: uuid("company_id").notNull(),
  email: text("email").notNull(),
  role: text("role", { enum: ["company_admin", "hr_manager", "line_manager", "employee"] }).notNull(),
  status: text("status", { enum: ["pending", "accepted", "revoked", "expired"] }).notNull(),
  invitedBy: uuid("invited_by"),
  acceptedBy: uuid("accepted_by"),
  acceptedAt: ts("accepted_at"),
  revokedAt: ts("revoked_at"),
  expiresAt: ts("expires_at").notNull(),
  lastSentAt: ts("last_sent_at"),
  createdAt: ts("created_at").notNull().defaultNow(),
  updatedAt: ts("updated_at").notNull().defaultNow(),
});

export const platformAdmins = pgTable("platform_admins", {
  userId: uuid("user_id").primaryKey(),
  createdAt: ts("created_at").notNull().defaultNow(),
});

export const auditEvents = pgTable("audit_events", {
  id: uuid("id").primaryKey().defaultRandom(),
  companyId: uuid("company_id"),
  actorUserId: uuid("actor_user_id"),
  action: text("action").notNull(),
  targetType: text("target_type"),
  targetId: uuid("target_id"),
  metadataJson: jsonb("metadata_json").$type<Record<string, unknown>>().notNull(),
  requestId: text("request_id"),
  createdAt: ts("created_at").notNull().defaultNow(),
});

export const planCatalog = pgTable("plan_catalog", {
  id: uuid("id").primaryKey().defaultRandom(),
  code: text("code").notNull(),
  version: integer("version").notNull(),
  name: text("name").notNull(),
  monthlyFeeZar: numeric("monthly_fee_zar", { precision: 12, scale: 2 }).notNull(), // string: no float money
  onboardingFeeZar: numeric("onboarding_fee_zar", { precision: 12, scale: 2 }),
  employeeSeatCap: integer("employee_seat_cap"),
  monthlyAiUnitAllowance: integer("monthly_ai_unit_allowance").notNull(),
  featuresJson: jsonb("features_json").$type<Record<string, unknown>>().notNull(),
  status: text("status", { enum: ["draft", "active", "retired"] }).notNull(),
  activeFrom: ts("active_from"),
  activeTo: ts("active_to"),
  createdAt: ts("created_at").notNull().defaultNow(),
});

export const tenantSubscriptions = pgTable("tenant_subscriptions", {
  id: uuid("id").primaryKey().defaultRandom(),
  companyId: uuid("company_id").notNull(),
  planCatalogId: uuid("plan_catalog_id").notNull(),
  status: text("status", { enum: ["trial", "active", "past_due", "cancelled"] }).notNull(),
  billingProvider: text("billing_provider"),
  billingProviderRef: text("billing_provider_ref"),
  currentPeriodStart: ts("current_period_start"),
  currentPeriodEnd: ts("current_period_end"),
  renewsAt: ts("renews_at"),
  cancelledAt: ts("cancelled_at"),
  lastInvoiceRef: text("last_invoice_ref"),
  createdAt: ts("created_at").notNull().defaultNow(),
  updatedAt: ts("updated_at").notNull().defaultNow(),
});
