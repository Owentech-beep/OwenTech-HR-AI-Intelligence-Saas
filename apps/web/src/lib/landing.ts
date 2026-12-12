import type { CompanyRole } from "@owentech/shared";

/**
 * Where each role lands after joining a company. Role dashboards are built after M2 (roadmap), so every
 * role goes to the account page for now; this is the one place to point each role at its dashboard later.
 */
const LANDING: Record<CompanyRole, string> = {
  company_admin: "/me",
  hr_manager: "/me",
  line_manager: "/me",
  employee: "/me",
};

export function landingPathFor(role: CompanyRole): string {
  return LANDING[role];
}

/** One-off message shown on the landing page (passed in router state, never in the URL). */
export interface FlashMessage {
  title: string;
  body: string;
}

export function readFlash(state: unknown): FlashMessage | null {
  const flash = (state as { flash?: Partial<FlashMessage> } | null)?.flash;
  return flash && typeof flash.title === "string" && typeof flash.body === "string"
    ? { title: flash.title, body: flash.body }
    : null;
}
