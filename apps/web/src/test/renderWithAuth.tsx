import type { ReactElement } from "react";
import { render } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { vi } from "vitest";
import type { MeResponse } from "@owentech/shared";
import { AuthContext, type AuthContextValue } from "../auth/AuthContext";

/** Synthetic test data only. */
export const IDS = {
  user: "8f2c3b1e-4d5a-4b6c-9d7e-1f2a3b4c5d6e",
  companyA: "1a2b3c4d-5e6f-4a1b-8c2d-3e4f5a6b7c8d",
  companyB: "2b3c4d5e-6f7a-4b2c-9d3e-4f5a6b7c8d9e",
  membershipA: "3c4d5e6f-7a8b-4c3d-8e4f-5a6b7c8d9e0f",
  membershipB: "4d5e6f7a-8b9c-4d4e-9f5a-6b7c8d9e0f1a",
};

export function fakeAuth(overrides: Partial<AuthContextValue> = {}): AuthContextValue {
  return {
    status: "signedIn",
    user: { id: IDS.user, email: "thandi@example.test" },
    getAccessToken: vi.fn().mockResolvedValue("test-access-token"),
    sendMagicLink: vi.fn().mockResolvedValue("sent"),
    verifyEmailLink: vi.fn().mockResolvedValue("ok"),
    adoptLinkSession: vi.fn().mockResolvedValue("ok"),
    signOut: vi.fn().mockResolvedValue(undefined),
    ...overrides,
  };
}

export function renderWithAuth(ui: ReactElement, { auth = fakeAuth(), path = "/" } = {}) {
  const result = render(
    <AuthContext value={auth}>
      <MemoryRouter initialEntries={[path]}>{ui}</MemoryRouter>
    </AuthContext>,
  );
  return { ...result, auth };
}

type Membership = MeResponse["memberships"][number];

export function membership(
  which: "A" | "B",
  overrides: { role?: Membership["role"]; status?: Membership["company"]["status"] } = {},
): Membership {
  return {
    membershipId: which === "A" ? IDS.membershipA : IDS.membershipB,
    role: overrides.role ?? "employee",
    company: {
      id: which === "A" ? IDS.companyA : IDS.companyB,
      name: which === "A" ? "Acacia Logistics" : "Baobab Retail",
      slug: which === "A" ? "acacia-logistics" : "baobab-retail",
      status: overrides.status ?? "active",
      timezone: "Africa/Johannesburg",
    },
  };
}

export function meResponse(memberships: Membership[], extra: Partial<MeResponse> = {}): MeResponse {
  return {
    user: { id: IDS.user, email: "thandi@example.test", fullName: "Thandi Test" },
    isPlatformAdmin: false,
    memberships,
    ...extra,
  };
}

export function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}
