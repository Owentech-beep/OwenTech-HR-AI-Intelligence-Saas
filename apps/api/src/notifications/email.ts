/**
 * Email sender adapter (Technical Spec §3 "Transactional email": Resend or equivalent). Business logic depends
 * on this interface only. Implementations never log recipients, subjects or bodies.
 *
 * Until Owen sets up Resend and a sending domain (decisions-for-owen §B, planned near launch), the worker uses
 * `unconfiguredEmailSender`: notify jobs then finish as cancelled / email_not_configured and the app works
 * without email.
 */

export interface EmailMessage {
  to: string;
  subject: string;
  text: string;
  /** Same key = same email: a retried job never sends twice (Resend `Idempotency-Key`). */
  idempotencyKey: string;
}

export interface EmailSender {
  readonly configured: boolean;
  send(message: EmailMessage): Promise<void>;
}

/** Sending failed. The message is fixed text plus an HTTP status at most, never provider response bodies. */
export class EmailError extends Error {
  constructor(
    readonly code: "unavailable" | "rate_limited" | "auth" | "rejected" | "not_configured",
    readonly retryable: boolean,
    readonly status?: number,
  ) {
    super(`email provider error: ${code}${status ? ` (HTTP ${status})` : ""}`);
    this.name = "EmailError";
  }
}

export const unconfiguredEmailSender: EmailSender = {
  configured: false,
  send: () => Promise.reject(new EmailError("not_configured", false)),
};

export interface ResendOptions {
  apiKey: string;
  /** e.g. "OwenTech HR <hr@notify.example.co.za>" — must be on a domain verified in Resend. */
  from: string;
  timeoutMs?: number;
  fetch?: typeof fetch;
}

const RESEND_URL = "https://api.resend.com/emails";

export function createResendEmailSender(opts: ResendOptions): EmailSender {
  const doFetch = opts.fetch ?? fetch;
  return {
    configured: true,
    async send(m) {
      let res: Response;
      try {
        res = await doFetch(RESEND_URL, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${opts.apiKey}`,
            "Content-Type": "application/json",
            "Idempotency-Key": m.idempotencyKey.slice(0, 256),
          },
          body: JSON.stringify({ from: opts.from, to: [m.to], subject: m.subject, text: m.text }),
          signal: AbortSignal.timeout(opts.timeoutMs ?? 15_000),
        });
      } catch {
        throw new EmailError("unavailable", true);
      }
      if (res.ok) return;
      if (res.status === 429) throw new EmailError("rate_limited", true, 429);
      if (res.status === 401 || res.status === 403) throw new EmailError("auth", true, res.status);
      if (res.status >= 500) throw new EmailError("unavailable", true, res.status);
      // 400/422: the message itself was refused (bad address, unverified domain…). Retrying won't help.
      throw new EmailError("rejected", false, res.status);
    },
  };
}
