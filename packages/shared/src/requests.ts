import { z } from "zod";

/**
 * HR requests (M6, Technical Spec §5 hr_requests and §7, PRD §5.4). Employees raise requests; company admins
 * and HR managers triage and resolve them. Request text is employee-written data: rendered as text only,
 * never sent to an AI provider, never put in emails or logs.
 */

export const REQUEST_SUBJECT_MIN = 3;
export const REQUEST_SUBJECT_MAX = 150;
export const REQUEST_TEXT_MAX = 4000;
export const REQUESTS_PAGE_SIZE = 25;
/** A requester can reopen a resolved request by replying within this many days. */
export const REQUEST_REOPEN_DAYS = 14;

export const REQUEST_CATEGORIES = [
  "leave",
  "pay_and_benefits",
  "working_hours",
  "policies",
  "documents_and_letters",
  "onboarding",
  "workplace_concern",
  "other",
] as const;
export const requestCategorySchema = z.enum(REQUEST_CATEGORIES);
export type RequestCategory = z.infer<typeof requestCategorySchema>;

export const REQUEST_CATEGORY_LABELS: Record<RequestCategory, string> = {
  leave: "Leave",
  pay_and_benefits: "Pay and benefits",
  working_hours: "Working hours",
  policies: "Policies",
  documents_and_letters: "Documents and letters",
  onboarding: "Onboarding",
  workplace_concern: "Workplace concern",
  other: "Other",
};

export const REQUEST_PRIORITIES = ["low", "normal", "high", "urgent"] as const;
export const requestPrioritySchema = z.enum(REQUEST_PRIORITIES);
export type RequestPriority = z.infer<typeof requestPrioritySchema>;

export const REQUEST_PRIORITY_LABELS: Record<RequestPriority, string> = {
  low: "Low",
  normal: "Normal",
  high: "High",
  urgent: "Urgent",
};

export const REQUEST_STATUSES = [
  "open",
  "triaged",
  "in_progress",
  "waiting_for_employee",
  "resolved",
  "closed",
] as const;
export const requestStatusSchema = z.enum(REQUEST_STATUSES);
export type RequestStatus = z.infer<typeof requestStatusSchema>;

export const REQUEST_STATUS_LABELS: Record<RequestStatus, string> = {
  open: "Open",
  triaged: "Triaged",
  in_progress: "In progress",
  waiting_for_employee: "Waiting for you",
  resolved: "Resolved",
  closed: "Closed",
};

/** HR's wording for the same statuses (the employee sees "Waiting for you"). */
export const REQUEST_STATUS_LABELS_HR: Record<RequestStatus, string> = {
  ...REQUEST_STATUS_LABELS,
  waiting_for_employee: "Waiting for employee",
};

export const REQUEST_SOURCES = ["assistant", "employee_portal", "admin"] as const;
export type RequestSource = (typeof REQUEST_SOURCES)[number];

/** Statuses an HR user (company admin / HR manager) may move a request to. Mirrors the 0015 guard trigger. */
export const HR_TRANSITIONS: Record<RequestStatus, readonly RequestStatus[]> = {
  open: ["triaged", "in_progress", "resolved", "closed"],
  triaged: ["in_progress", "waiting_for_employee", "resolved", "closed"],
  in_progress: ["waiting_for_employee", "resolved", "closed"],
  waiting_for_employee: ["in_progress", "resolved", "closed"],
  resolved: ["closed", "in_progress"],
  closed: [],
};

/** Statuses from which the requester may withdraw (close) their own request. */
export const WITHDRAWABLE: readonly RequestStatus[] = [
  "open",
  "triaged",
  "in_progress",
  "waiting_for_employee",
];

export function canHrMoveTo(from: RequestStatus, to: RequestStatus): boolean {
  return HR_TRANSITIONS[from].includes(to);
}

/** Is a resolved request still within the requester's reopen window? */
export function canReopen(resolvedAt: string | Date | null, now: Date = new Date()): boolean {
  if (!resolvedAt) return false;
  const at = typeof resolvedAt === "string" ? new Date(resolvedAt) : resolvedAt;
  return now.getTime() - at.getTime() < REQUEST_REOPEN_DAYS * 24 * 60 * 60 * 1000;
}

// eslint-disable-next-line no-control-regex -- control characters are exactly what is being removed
const CONTROL_CHARS = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g;

/** Normalises free text: Windows newlines → \n, tabs → space, other control characters removed, trimmed. */
export function cleanRequestText(text: string): string {
  return text.replace(/\r\n?/g, "\n").replace(/\t/g, " ").replace(CONTROL_CHARS, "").trim();
}

const subjectSchema = z
  .string()
  .max(REQUEST_SUBJECT_MAX * 2)
  .transform((s) => cleanRequestText(s).replace(/\s+/g, " "))
  .pipe(z.string().min(REQUEST_SUBJECT_MIN).max(REQUEST_SUBJECT_MAX));

const bodySchema = (min: number) =>
  z
    .string()
    .max(REQUEST_TEXT_MAX * 2)
    .transform(cleanRequestText)
    .pipe(z.string().min(min).max(REQUEST_TEXT_MAX));

// ── Requests ─────────────────────────────────────────────────────────────────

/**
 * POST /hr-requests. `sourceMessageId` = the assistant answer that couldn't help (abstention): the request is
 * linked to it once; creating again for the same answer returns the existing request.
 */
export const createHrRequestSchema = z
  .object({
    subject: subjectSchema,
    description: bodySchema(0),
    category: requestCategorySchema,
    sourceMessageId: z.uuid().optional(),
  })
  .strict();
export type CreateHrRequest = z.infer<typeof createHrRequestSchema>;

/** PATCH /hr-requests/:id. HR may change any field; a requester may only send `{ status: "closed" }`. */
export const updateHrRequestSchema = z
  .object({
    status: requestStatusSchema.optional(),
    assignedToUserId: z.uuid().nullable().optional(),
    priority: requestPrioritySchema.optional(),
    category: requestCategorySchema.optional(),
    dueAt: z.iso.datetime({ offset: true }).nullable().optional(),
  })
  .strict()
  .refine((v) => Object.values(v).some((x) => x !== undefined), { message: "Nothing to change." });
export type UpdateHrRequest = z.infer<typeof updateHrRequestSchema>;

export const createHrRequestCommentSchema = z.object({ body: bodySchema(1) }).strict();
export type CreateHrRequestComment = z.infer<typeof createHrRequestCommentSchema>;

const csv = <T extends string>(values: readonly [T, ...T[]]) =>
  z
    .string()
    .max(200)
    .transform((s) => s.split(",").filter(Boolean))
    .pipe(z.array(z.enum(values)).max(values.length));

export const listHrRequestsQuerySchema = z
  .object({
    /** Comma-separated statuses. Default: everything except closed. "all" is not a status: omit to get the default. */
    status: csv(REQUEST_STATUSES).optional(),
    category: requestCategorySchema.optional(),
    /** HR only: a user id, "me" or "unassigned". */
    assignee: z.union([z.uuid(), z.enum(["me", "unassigned"])]).optional(),
    /** Created on or after / before (YYYY-MM-DD, South African date). */
    from: z.iso.date().optional(),
    to: z.iso.date().optional(),
    /** HR only: only requests I raised myself. */
    mine: z.enum(["true"]).optional(),
    cursor: z
      .string()
      .regex(/^[A-Za-z0-9_-]{1,200}$/)
      .optional(),
  })
  .strict();
export type ListHrRequestsQuery = z.infer<typeof listHrRequestsQuerySchema>;

// ── Responses ────────────────────────────────────────────────────────────────

export const requestPersonSchema = z.object({
  userId: z.uuid(),
  name: z.string(),
});
export type RequestPerson = z.infer<typeof requestPersonSchema>;

export const hrRequestSummarySchema = z.object({
  id: z.uuid(),
  number: z.number().int().positive(),
  subject: z.string(),
  category: requestCategorySchema,
  priority: requestPrioritySchema,
  status: requestStatusSchema,
  source: z.enum(REQUEST_SOURCES),
  requester: requestPersonSchema,
  assignee: requestPersonSchema.nullable(),
  dueAt: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
  resolvedAt: z.string().nullable(),
  commentCount: z.number().int().nonnegative(),
});
export type HrRequestSummary = z.infer<typeof hrRequestSummarySchema>;

export const hrRequestCommentSchema = z.object({
  id: z.uuid(),
  author: requestPersonSchema,
  /** The author manages requests (admin/HR manager) — shown as "HR". */
  fromHr: z.boolean(),
  body: z.string(),
  createdAt: z.string(),
});
export type HrRequestComment = z.infer<typeof hrRequestCommentSchema>;

export const hrRequestDetailSchema = z.object({
  request: hrRequestSummarySchema.extend({
    description: z.string(),
    /** The requester's own conversation, for their link back to the chat (null for HR viewers). */
    conversationId: z.uuid().nullable(),
    firstResponseAt: z.string().nullable(),
    closedAt: z.string().nullable(),
  }),
  comments: z.array(hrRequestCommentSchema),
  /** What the caller may do now (the server re-checks every action). */
  can: z.object({
    manage: z.boolean(),
    comment: z.boolean(),
    withdraw: z.boolean(),
    /** Replying will reopen this resolved request. */
    replyReopens: z.boolean(),
  }),
});
export type HrRequestDetail = z.infer<typeof hrRequestDetailSchema>;

export const listHrRequestsResponseSchema = z.object({
  requests: z.array(hrRequestSummarySchema),
  nextCursor: z.string().nullable(),
});
export type ListHrRequestsResponse = z.infer<typeof listHrRequestsResponseSchema>;

export const createHrRequestResponseSchema = z.object({
  request: hrRequestSummarySchema,
  /** True when a request already existed for this assistant answer (nothing new was created). */
  existing: z.boolean(),
});
export type CreateHrRequestResponse = z.infer<typeof createHrRequestResponseSchema>;

export const hrRequestResponseSchema = z.object({ request: hrRequestSummarySchema });
export type HrRequestResponse = z.infer<typeof hrRequestResponseSchema>;

export const hrRequestCommentResponseSchema = z.object({
  comment: hrRequestCommentSchema,
  request: hrRequestSummarySchema,
});
export type HrRequestCommentResponse = z.infer<typeof hrRequestCommentResponseSchema>;

export const assigneesResponseSchema = z.object({ assignees: z.array(requestPersonSchema) });
export type AssigneesResponse = z.infer<typeof assigneesResponseSchema>;
