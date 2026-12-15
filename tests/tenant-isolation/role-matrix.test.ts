import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import request from "supertest";
import type { Express } from "express";
import {
  COMPANY_ROLES,
  PERMISSIONS,
  hasPermission,
  type CompanyRole,
  type Permission,
} from "@owentech/shared";
import { FakeDataStore } from "../../apps/api/test/support/fake-store";
import { buildTestApp } from "../../apps/api/test/support/harness";
import { FakeDocumentStorage, FakeKnowledgeWorld } from "../../apps/api/test/support/fake-knowledge";
import { FakeEmbedder } from "../../apps/api/test/support/fake-embedder";
import { FakeAssistantWorld, FakeChatProvider } from "../../apps/api/test/support/fake-assistant";
import { FakeRequestWorld } from "../../apps/api/test/support/fake-requests";
import type { RateLimitSettings } from "../../apps/api/src/middleware/rate-limit";

/**
 * M9 role matrix (Technical Spec §16 "employee attempts admin endpoints", "company admin attempts platform-owner
 * endpoint"; threat model T3). Every API route is called as every kind of caller and the answer is compared with
 * the RBAC map in packages/shared/src/roles.ts:
 *
 *   - signed out                 → 401 UNAUTHENTICATED on every non-public route;
 *   - a company role without the route's permission → 403 FORBIDDEN;
 *   - a company role with it     → never 401/403 FORBIDDEN (a 400/404 for the dummy ids and bodies is fine:
 *                                   the caller got past the guards);
 *   - a signed-in user with no company → refused on every company route;
 *   - company roles on platform routes  → 403 FORBIDDEN; the platform admin gets through.
 *
 * The route list is read from the running Express app, so a new route that is missing from ACCESS fails the
 * test until someone classifies it. (Public `/plans` is not mounted by the test harness; plans.test.ts covers it.)
 */

type Access =
  | { kind: "public" }
  | { kind: "signed_in" }
  | { kind: "member" }
  | { kind: "permission"; permission: Permission }
  | { kind: "platform" };

const PUBLIC: Access = { kind: "public" };
const SIGNED_IN: Access = { kind: "signed_in" };
const MEMBER: Access = { kind: "member" };
const PLATFORM: Access = { kind: "platform" };
const can = (permission: Permission): Access => ({ kind: "permission", permission });

/** "METHOD /path" exactly as mounted (under /api/v1) → who may call it. */
const ACCESS: Record<string, Access> = {
  // Health (public)
  "GET /health/live": PUBLIC,
  "GET /health/ready": PUBLIC,
  // M2 identity level
  "GET /me": SIGNED_IN,
  "GET /invitations/:invitationId": SIGNED_IN,
  "POST /invitations/accept": SIGNED_IN,
  // M2 company
  "GET /company": can("company.read"),
  "PATCH /company": can("company.update"),
  "GET /company/members": can("members.read"),
  "PATCH /company/members/:membershipId": can("members.update"),
  "POST /company/invitations": can("invitations.create"),
  "DELETE /company/invitations/:invitationId": can("invitations.revoke"),
  // M2 platform
  "GET /platform/companies": PLATFORM,
  "POST /platform/companies": PLATFORM,
  "POST /platform/companies/:companyId/suspend": PLATFORM,
  "POST /platform/companies/:companyId/reactivate": PLATFORM,
  // M3/M4 knowledge
  "GET /knowledge/documents": can("knowledge.read"),
  "POST /knowledge/documents": can("knowledge.manage"),
  "GET /knowledge/documents/:documentId": can("knowledge.read"),
  "PATCH /knowledge/documents/:documentId": can("knowledge.manage"),
  "DELETE /knowledge/documents/:documentId": can("knowledge.manage"),
  "POST /knowledge/documents/:documentId/ingest": can("knowledge.manage"),
  "POST /knowledge/documents/:documentId/versions": can("knowledge.manage"),
  "POST /knowledge/search": can("knowledge.read"),
  // M5 assistant
  "GET /assistant/status": can("assistant.use"),
  "GET /conversations": can("assistant.use"),
  "POST /conversations": can("assistant.use"),
  "GET /conversations/:conversationId": can("assistant.use"),
  "PATCH /conversations/:conversationId": can("assistant.use"),
  "POST /conversations/:conversationId/messages": can("assistant.use"),
  "POST /messages/:messageId/feedback": can("assistant.use"),
  // M6 HR requests
  "GET /hr-requests": can("requests.create"),
  "POST /hr-requests": can("requests.create"),
  "GET /hr-requests/assignees": can("requests.manage"),
  "GET /hr-requests/:requestId": can("requests.create"),
  "PATCH /hr-requests/:requestId": can("requests.create"),
  "POST /hr-requests/:requestId/comments": can("requests.create"),
  // M7 usage
  "GET /company/entitlements": MEMBER,
  "GET /company/usage": can("usage.read"),
  "GET /company/dashboard": can("usage.read"),
  "GET /platform/usage": PLATFORM,
  "GET /platform/health": PLATFORM,
  "PUT /platform/companies/:companyId/subscription": PLATFORM,
  "GET /platform/companies/:companyId/usage-blocks": PLATFORM,
  "POST /platform/companies/:companyId/usage-blocks": PLATFORM,
  "POST /platform/companies/:companyId/usage-blocks/:blockId/void": PLATFORM,
  // M8 incidents
  "GET /platform/incidents": PLATFORM,
  "POST /platform/incidents/:incidentId/resolve": PLATFORM,
  "POST /platform/incidents/:incidentId/retry-alert": PLATFORM,
};

type Caller = CompanyRole | "anonymous" | "no_company" | "platform_admin";
const CALLERS: Caller[] = ["anonymous", "no_company", "platform_admin", ...COMPANY_ROLES];

interface Layer {
  rawPath?: string;
  route?: { path: string; methods: Record<string, boolean> };
  handle?: { stack?: Layer[] };
}

/** Every "METHOD /path" the app serves under /api/v1, read from Express 5's router stack. */
function mountedRoutes(app: Express): string[] {
  const out: string[] = [];
  const walk = (stack: Layer[], prefix: string) => {
    for (const layer of stack) {
      if (layer.route) {
        for (const [method, on] of Object.entries(layer.route.methods)) {
          if (on && method !== "_all") out.push(`${method.toUpperCase()} ${prefix}${layer.route.path}`);
        }
      } else if (layer.handle?.stack) {
        const mount = layer.rawPath && layer.rawPath !== "/" ? layer.rawPath : "";
        walk(layer.handle.stack, prefix + mount);
      }
    }
  };
  walk((app as unknown as { router: { stack: Layer[] } }).router.stack, "");
  return out.map((r) => r.replace(" /api/v1/", " /"));
}

const NO_LIMIT = { limit: 100_000, windowMs: 60_000 };
const RATE_LIMITS: RateLimitSettings = {
  ip: NO_LIMIT,
  user: NO_LIMIT,
  invitationsPerCompany: NO_LIMIT,
  invitationActionsPerUser: NO_LIMIT,
  uploadsPerCompany: NO_LIMIT,
  searchesPerCompany: NO_LIMIT,
  assistantMessagesPerUser: NO_LIMIT,
  assistantMessagesPerCompany: NO_LIMIT,
  requestCreatesPerUser: NO_LIMIT,
  requestCommentsPerUser: NO_LIMIT,
  mismatchAuditsPerUser: NO_LIMIT,
  platformDeniedAuditsPerUser: NO_LIMIT,
};

/** Should this caller get past the guards of a route with this access rule? */
function allowed(access: Access, caller: Caller): boolean {
  switch (access.kind) {
    case "public":
      return true;
    case "signed_in":
      return caller !== "anonymous";
    case "platform":
      return caller === "platform_admin";
    case "member":
      return (COMPANY_ROLES as readonly string[]).includes(caller);
    case "permission":
      return (
        (COMPANY_ROLES as readonly string[]).includes(caller) &&
        hasPermission(caller as CompanyRole, access.permission)
      );
  }
}

describe("role matrix: every API route × every kind of caller (T3)", () => {
  let app: Express;
  let routes: string[];
  const tokens = new Map<Caller, string>();

  beforeAll(async () => {
    const store = new FakeDataStore();
    const knowledge = new FakeKnowledgeWorld();
    const assistant = new FakeAssistantWorld(knowledge);
    const requests = new FakeRequestWorld(store, assistant, knowledge);
    const built = await buildTestApp(store, {
      rateLimits: RATE_LIMITS,
      knowledge: {
        store: knowledge.knowledgeStore(),
        storage: new FakeDocumentStorage(),
        embedder: new FakeEmbedder(),
      },
      assistant: { store: assistant.store(), provider: new FakeChatProvider() },
      requests: { store: requests.store() },
    });
    app = built.app;
    routes = mountedRoutes(app);

    const company = store.addCompany({ name: "Matrix Manufacturing" });
    for (const role of COMPANY_ROLES) {
      const user = store.addUser(`${role}@matrix.example`);
      store.addMembership(company.id, user.id, role);
      knowledge.addActiveMember(company.id, user.id, user.email);
      tokens.set(role, `Bearer ${await built.tokenFor(user)}`);
    }
    const loner = store.addUser("loner@matrix.example");
    tokens.set("no_company", `Bearer ${await built.tokenFor(loner)}`);
    const owner = store.addUser("owner@owentech.example");
    // The usage and incident stores re-check platform admin themselves (as their SQL functions do).
    store.state.platformAdmins.push(owner.id);
    built.usage.platformAdmins.add(owner.id);
    built.incidents.platformAdmins.add(owner.id);
    tokens.set("platform_admin", `Bearer ${await built.tokenFor(owner)}`);
  });

  it("every mounted route is classified, and every classified route is mounted", () => {
    const unclassified = routes.filter((r) => !(r in ACCESS));
    const stale = Object.keys(ACCESS).filter((r) => !routes.includes(r));
    expect(unclassified, "add these routes to ACCESS").toEqual([]);
    expect(stale, "these ACCESS entries no longer exist").toEqual([]);
  });

  it("every permission in the RBAC map protects at least one route", () => {
    const used = new Set(
      Object.values(ACCESS).flatMap((a) => (a.kind === "permission" ? [a.permission] : [])),
    );
    expect(PERMISSIONS.filter((p) => !used.has(p))).toEqual([]);
  });

  for (const [route, access] of Object.entries(ACCESS)) {
    it(`${route} (${access.kind === "permission" ? access.permission : access.kind})`, async () => {
      const [method, path] = route.split(" ") as [string, string];
      const url = `/api/v1${path.replace(/:[A-Za-z]+/g, () => randomUUID())}`;
      for (const caller of CALLERS) {
        let req = request(app)[method.toLowerCase() as "get" | "post" | "patch" | "put" | "delete"](url);
        const token = tokens.get(caller);
        if (token) req = req.set("Authorization", token);
        if (method !== "GET" && method !== "DELETE") req = req.send({});
        const res = await req;
        const code: string | undefined = res.body?.error?.code;
        const seen = `${caller} → ${res.status} ${code ?? ""}`;

        if (allowed(access, caller)) {
          expect(res.status, seen).not.toBe(401);
          expect(code, seen).not.toBe("FORBIDDEN");
          expect(code, seen).not.toBe("UNAUTHENTICATED");
          expect(code, seen).not.toBe("NO_ACTIVE_MEMBERSHIP");
        } else if (caller === "anonymous") {
          expect(res.status, seen).toBe(401);
          expect(code, seen).toBe("UNAUTHENTICATED");
        } else {
          expect(res.status, seen).toBe(403);
        }
        // Whatever the outcome, a 500 means a guard or handler crashed on hostile input.
        expect(res.status, seen).toBeLessThan(500);
      }
    });
  }
});
