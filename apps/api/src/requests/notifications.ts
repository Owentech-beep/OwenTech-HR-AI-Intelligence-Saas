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

export interface RenderedEmail {
  subject: string;
  text: string;
}

/** Plain-text email. Everything interpolated is a number, a fixed label or the app's own URL. */
export function renderEmail(p: NotifyPayload, appUrl: string): RenderedEmail {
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
