import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { APP_URL } from "./fixture";

/** The invitation link the E2E stack saved instead of emailing (see apps/api/scripts/e2e-stack.ts). */
export function invitationLink(email: string): string {
  const file = join(process.env.E2E_OUTBOX_DIR!, `invite-${email.toLowerCase()}.json`);
  if (!existsSync(file)) throw new Error("E2E: no invitation was saved for this address");
  const { invitationId, tokenHash, type } = JSON.parse(readFileSync(file, "utf8")) as Record<string, string>;
  const next = `/accept-invitation?invitationId=${invitationId}`;
  return `${APP_URL}/auth/confirm?next=${encodeURIComponent(next)}&token_hash=${tokenHash}&type=${type}`;
}
