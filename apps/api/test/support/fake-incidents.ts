import type { IncidentEventType } from "@owentech/shared";
import { createIncidentRecorder, type IncidentRecorder } from "../../src/incidents/recorder";
import type { IncidentRecord, PlatformIncidentStore } from "../../src/incidents/types";
import type { UserContext } from "../../src/tenancy/types";
import { mapIncidentDbError } from "../../src/incidents/pg-store";

const dbError = (code: string) => Object.assign(new Error(code), { code });

/**
 * In-memory M8 world: captures every incident the code reports (through the real recorder, so its code
 * cleaning is exercised) and plays the platform functions. Counting, thresholds and the outbox are SQL and
 * are covered by test/integration/incidents.int.test.ts.
 */
export class FakeIncidentWorld {
  recorded: {
    eventType: IncidentEventType;
    detailCode: string | null;
    correlationId: string | null;
    companyId: string | null;
  }[] = [];
  incidents: IncidentRecord[] = [];
  platformAdmins = new Set<string>();
  resolved: { id: string; note: string; requestId: string }[] = [];
  retried: string[] = [];
  failWrites = false;

  recorder(): IncidentRecorder {
    return createIncidentRecorder({
      store: {
        recordIncident: async (eventType, detailCode, correlationId, companyId) => {
          if (this.failWrites) throw dbError("08006");
          this.recorded.push({ eventType, detailCode, correlationId, companyId });
        },
      },
      logger: { error: () => undefined, warn: () => undefined, info: () => undefined } as never,
      pauseMs: 0,
    });
  }

  of(eventType: IncidentEventType) {
    return this.recorded.filter((r) => r.eventType === eventType);
  }

  store(): PlatformIncidentStore {
    return {
      asPlatform: async (user: UserContext, fn) => {
        try {
          if (!this.platformAdmins.has(user.userId)) throw dbError("OTPA1");
          return await fn({
            list: async (status) =>
              this.incidents.filter(
                (i) => status === "all" || (status === "open") === (i.status !== "resolved"),
              ),
            resolve: async (id, note, requestId) => {
              const i = this.incidents.find((x) => x.id === id && x.status !== "resolved");
              if (!i) throw dbError("OTNF1");
              i.status = "resolved";
              i.resolutionNote = note;
              i.resolvedAt = new Date();
              this.resolved.push({ id, note, requestId });
            },
            retryAlert: async (id) => {
              const i = this.incidents.find((x) => x.id === id && x.alert?.status === "dead_letter");
              if (!i || !i.alert) throw dbError("OTNF1");
              i.alert = { ...i.alert, status: "pending", attempts: 0 };
              this.retried.push(id);
            },
          });
        } catch (err) {
          throw mapIncidentDbError(err);
        }
      },
    };
  }
}
