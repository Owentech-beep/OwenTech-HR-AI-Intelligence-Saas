import type { Logger } from "../lib/logger";
import { buildWebhookPayload, type PayloadContext } from "./payload";
import { DELIVERY_HEADER, SIGNATURE_HEADER, TIMESTAMP_HEADER, signBody } from "./signature";

/**
 * M8 notifier (spec §10.1 steps 4–7, ADR-008): a second loop in the worker process. It claims one due alert at
 * a time from notification_outbox (FOR UPDATE SKIP LOCKED + lease, so two workers never send the same row),
 * posts it to the private n8n webhook signed with HMAC, and records the result: sent, retry later with
 * backoff (2, 4, 8 … minutes), or dead_letter after the last attempt (shown on the Platform page).
 * Logs carry the outbox id, incident id, attempt and a short code only: never the URL, secret or payload.
 */

export interface ClaimedAlert {
  id: string;
  incidentId: string;
  payload: unknown;
  attempt: number;
  maxAttempts: number;
}

export type AlertOutcome = "sent" | "failed" | "dead_letter";

export interface OutboxStore {
  claim(workerId: string, leaseSeconds: number): Promise<ClaimedAlert | null>;
  /** Returns the outbox row's new status. */
  finish(id: string, ok: boolean, errorCode: string | null): Promise<string>;
}

export interface NotifierConfig {
  webhookUrl: string;
  secret: string;
  timeoutMs: number;
  pollIntervalMs: number;
  leaseSeconds?: number;
}

export interface NotifierDeps {
  store: OutboxStore;
  config: NotifierConfig;
  environment: PayloadContext["environment"];
  appUrl: string;
  logger: Logger;
  workerId: string;
  fetchFn?: typeof fetch;
  now?: () => Date;
}

export function createNotifier(deps: NotifierDeps) {
  const { store, config, environment, appUrl, logger, workerId } = deps;
  const fetchFn = deps.fetchFn ?? fetch;
  const now = deps.now ?? (() => new Date());
  const leaseSeconds = config.leaseSeconds ?? Math.max(30, Math.ceil(config.timeoutMs / 1000) * 3);

  /** Posts one alert. Returns null when ok, otherwise a short error code. */
  async function post(alert: ClaimedAlert): Promise<string | null> {
    const sentAt = now();
    const payload = buildWebhookPayload(alert.payload, { environment, appUrl, sentAt });
    if (!payload) return "invalid_payload";
    const body = JSON.stringify(payload);
    const timestamp = Math.floor(sentAt.getTime() / 1000);
    try {
      const res = await fetchFn(config.webhookUrl, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          [TIMESTAMP_HEADER]: String(timestamp),
          [SIGNATURE_HEADER]: signBody(config.secret, timestamp, body),
          [DELIVERY_HEADER]: alert.id,
        },
        body,
        redirect: "error", // a redirect could send the signed alert somewhere else
        signal: AbortSignal.timeout(config.timeoutMs),
      });
      // Drain the body so the connection can be reused; its content is not trusted or logged.
      await res.arrayBuffer().catch(() => undefined);
      return res.ok ? null : `http_${res.status}`;
    } catch (err) {
      const name = (err as { name?: string } | null)?.name;
      return name === "TimeoutError" || name === "AbortError" ? "timeout" : "network";
    }
  }

  /** Delivers at most one alert. Returns null when nothing was due. */
  async function tick(): Promise<AlertOutcome | null> {
    const alert = await store.claim(workerId, leaseSeconds);
    if (!alert) return null;
    const error = await post(alert);
    const status = await store.finish(alert.id, error === null, error);
    const outcome: AlertOutcome =
      status === "sent" ? "sent" : status === "dead_letter" ? "dead_letter" : "failed";
    const fields = { outboxId: alert.id, incidentId: alert.incidentId, attempt: alert.attempt, code: error };
    if (outcome === "sent") logger.info(fields, "incident alert sent");
    else if (outcome === "dead_letter")
      logger.error(fields, "incident alert dead-lettered after its last attempt");
    else logger.warn(fields, "incident alert failed; it will be retried");
    return outcome;
  }

  let stopping = false;
  let wake: (() => void) | null = null;
  let loop: Promise<void> | null = null;
  const sleep = (ms: number) =>
    new Promise<void>((resolve) => {
      const t = setTimeout(resolve, ms);
      wake = () => {
        clearTimeout(t);
        resolve();
      };
    });

  return {
    tick,
    start() {
      if (loop) return;
      loop = (async () => {
        while (!stopping) {
          try {
            if ((await tick()) === null) await sleep(config.pollIntervalMs);
          } catch (err) {
            logger.error({ errorName: (err as Error)?.name }, "notifier loop error");
            await sleep(config.pollIntervalMs);
          }
        }
      })();
    },
    async stop() {
      stopping = true;
      wake?.();
      await loop;
    },
  };
}

export type Notifier = ReturnType<typeof createNotifier>;
