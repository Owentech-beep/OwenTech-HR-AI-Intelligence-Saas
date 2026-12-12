import { describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import type { Request } from "express";
import { collectTenantClaims, resolveTenant } from "./auth";
import type { ResolvedMembership } from "../tenancy/types";

const membership = (companyId = randomUUID()): ResolvedMembership => ({
  membershipId: randomUUID(),
  role: "employee",
  company: { id: companyId, name: "Co", slug: "co", status: "active", timezone: "Africa/Johannesburg" },
});

const fakeReq = (headers: Record<string, string> = {}, query: object = {}, body: unknown = undefined) =>
  ({
    get: (n: string) => headers[n.toLowerCase()],
    query,
    body,
  }) as unknown as Request;

describe("resolveTenant", () => {
  it("0 memberships → no_membership", () => {
    expect(resolveTenant([], []).kind).toBe("no_membership");
  });

  it("1 membership and no claim → that membership", () => {
    const m = membership();
    expect(resolveTenant([m], [])).toEqual({ kind: "ok", membership: m });
  });

  it("many memberships and no claim → selection required", () => {
    expect(resolveTenant([membership(), membership()], []).kind).toBe("selection_required");
  });

  it("many memberships + header naming one of them → that membership", () => {
    const a = membership();
    const b = membership();
    const r = resolveTenant([a, b], [{ source: "header", value: b.company.id }]);
    expect(r).toEqual({ kind: "ok", membership: b });
  });

  it("claim naming a company the user is not in → mismatch (audited against their own company)", () => {
    const a = membership();
    const r = resolveTenant([a], [{ source: "body", value: randomUUID() }]);
    expect(r).toMatchObject({ kind: "mismatch", auditCompanyId: a.company.id });
  });

  it("many memberships + foreign claim → mismatch with no audit company", () => {
    const r = resolveTenant([membership(), membership()], [{ source: "query", value: randomUUID() }]);
    expect(r).toMatchObject({ kind: "mismatch", auditCompanyId: null });
  });

  it("conflicting claims (both the user's own) → mismatch", () => {
    const a = membership();
    const b = membership();
    const r = resolveTenant(
      [a, b],
      [
        { source: "header", value: a.company.id },
        { source: "body", value: b.company.id },
      ],
    );
    expect(r.kind).toBe("mismatch");
  });

  it("non-UUID claim → mismatch", () => {
    expect(resolveTenant([membership()], [{ source: "header", value: "' or 1=1 --" }]).kind).toBe("mismatch");
  });
});

describe("collectTenantClaims", () => {
  it("collects header, query and body tenant ids (both spellings), lower-cased", () => {
    const id = randomUUID().toUpperCase();
    const claims = collectTenantClaims(
      fakeReq({ "x-company-id": id }, { company_id: id }, { companyId: id, name: "x" }),
    );
    expect(claims.map((c) => c.source).sort()).toEqual(["body", "header", "query"]);
    expect(new Set(claims.map((c) => c.value))).toEqual(new Set([id.toLowerCase()]));
  });

  it("flattens array query values and stringifies non-strings so they can't slip through", () => {
    const claims = collectTenantClaims(fakeReq({}, { companyId: ["a", "b"] }, { company_id: { $ne: null } }));
    expect(claims).toHaveLength(3);
  });

  it("ignores absent values", () => {
    expect(collectTenantClaims(fakeReq())).toEqual([]);
  });
});
