import { z } from "zod";
import {
  REQUEST_CATEGORY_LABELS,
  REQUEST_STATUS_LABELS,
  requestCategorySchema,
  requestStatusSchema,
} from "@owentech/shared";

/**
 * HR request email notifications (M6 plan §7). The API queues a `notify.email` job in the SAME transaction as
 * the change; the worker sends it. Payloads and emails carry the request number, category and status only:
 * never the subject, description, comment text, or anyone's name (Technical Spec §11: notifications must not
 * reveal another employee's data). Recipients are user ids; the worker resolves their addresses with
 * app.member_emails(), which only answers for active members of the job's company.
 */

export const NOTIFY_EMAIL_JOB_TYPE = "notify.email";

export const NOTIFY_TEMPLATES = [
  "request_created",
  "request_status",
  "request_comment",
  "request_assigned",
] as const;
export type NotifyTemplate = (typeof NOTIFY_TEMPLATES)[number];

export const notifyPayloadSchema = z
  .object({
    template: z.enum(NOTIFY_TEMPLATES),
    requestId: z.uuid(),
    number: z.number().int().positive(),
    category: requestCategorySchema,
    status: requestStatusSchema,
    /** Who receives it: the requester or HR (wording differs). */
    audience: z.enum(["requester", "hr"]),
    recipients: z.array(z.uuid()).min(1).max(50),
  })
  .strict();
export type NotifyPayload = z.infer<typeof notifyPayloadSchema>;

/**
 * M7: the 80%/100% AI usage warning, queued by app.usage_record_crossings() (migration 0016) for the company's
 * admins. It carries the threshold and the month only.
 */
export const usageNotifyPayloadSchema = z
  .object({
    template: z.literal("usage_threshold"),
    threshold: z.union([z.literal(80), z.literal(100)]),
    /** The usage month, YYYY-MM (South African time). */
    period: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/),
    recipients: z.array(z.uuid()).min(1).max(50),
  })
  .strict();
export type UsageNotifyPayload = z.infer<typeof usageNotifyPayloadSchema>;

/** Everything a notify.email job may carry. */
export const emailJobPayloadSchema = z.union([notifyPayloadSchema, usageNotifyPayloadSchema]);
export type EmailJobPayload = z.infer<typeof emailJobPayloadSchema>;

const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

/** "2026-12" → { label: "December 2026", next: "1 January 2027" }. */
function monthWords(period: string): { label: string; next: string } {
  const [y, m] = period.split("-").map(Number) as [number, number];
  const nextMonth = m === 12 ? 1 : m + 1;
  const nextYear = m === 12 ? y + 1 : y;
  return { label: `${MONTHS[m - 1]} ${y}`, next: `1 ${MONTHS[nextMonth - 1]} ${nextYear}` };
}

function renderUsageEmail(p: UsageNotifyPayload, appUrl: string): RenderedEmail {
  const link = `${appUrl.replace(/\/+$/, "")}/usage`;
  const { label, next } = monthWords(p.period);
  const footer = [
    "",
    `See your usage in OwenTech HR: ${link}`,
    "",
    "You receive this because you are a company admin in your company's OwenTech HR workspace.",
  ];
  if (p.threshold === 80) {
    return {
      subject: `Your company has used 80% of its AI allowance for ${label}`,
      text: [
        `Your company has used 80% of its HR assistant allowance for ${label}.`,
        `When it is used up, the assistant pauses until ${next}. HR requests keep working.`,
        "To add extra units for this month, contact OwenTech.",
        ...footer,
      ].join("\n"),
    };
  }
  return {
    subject: `Your company's AI allowance for ${label} is used up`,
    text: [
      `Your company has used all of its HR assistant allowance for ${label}.`,
      `The assistant is paused until ${next}, unless OwenTech adds extra units. HR requests keep working.`,
      "To add extra units for this month, contact OwenTech.",
      ...footer,
    ].join("\n"),
  };
}

export interface RenderedEmail {
  subject: string;
  text: string;
}

/** Plain-text email. Everything interpolated is a number, a fixed label or the app's own URL. */
export function renderEmail(p: EmailJobPayload, appUrl: string): RenderedEmail {
  if (p.template === "usage_threshold") return renderUsageEmail(p, appUrl);
  const link = `${appUrl.replace(/\/+$/, "")}/requests/${p.requestId}`;
  const category = REQUEST_CATEGORY_LABELS[p.category];
  const status = REQUEST_STATUS_LABELS[p.status];
  const footer = [
    "",
    `Open it in OwenTech HR: ${link}`,
    "",
    "For your privacy, this email doesn't include the request's details. Sign in to read them.",
    "You receive this because of your role in your company's OwenTech HR workspace.",
  ];
  let subject: string;
  let lead: string;
  switch (p.template) {
    case "request_created":
      subject = `New HR request #${p.number} (${category})`;
      lead = `A new HR request, #${p.number} in ${category}, is waiting for your team.`;
      break;
    case "request_assigned":
      subject = `HR request #${p.number} was assigned to you`;
      lead = `HR request #${p.number} (${category}) was assigned to you.`;
      break;
    case "request_status":
      subject = `Your HR request #${p.number} is now ${status.toLowerCase()}`;
      lead =
        p.status === "waiting_for_employee"
          ? `HR needs something from you on your request #${p.number} (${category}).`
          : `Your HR request #${p.number} (${category}) is now ${status.toLowerCase()}.`;
      break;
    case "request_comment":
      subject =
        p.audience === "requester"
          ? `HR replied to your request #${p.number}`
          : `New reply on HR request #${p.number}`;
      lead =
        p.audience === "requester"
          ? `HR replied to your request #${p.number} (${category}).`
          : `The employee replied on HR request #${p.number} (${category}).`;
      break;
  }
  return { subject, text: [lead, ...footer].join("\n") };
}
