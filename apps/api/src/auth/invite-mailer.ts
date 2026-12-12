import { createClient } from "@supabase/supabase-js";

export type InviteSendResult = "sent" | "existing_user";

/**
 * Sends invitation emails. M2 uses Supabase's built-in invite email (plan §9 item 3); M8 swaps in Resend.
 * Tests use a fake. The result is never shown to the client, so responses don't reveal whether an email
 * already has an account.
 */
export interface InviteMailer {
  sendInvite(input: { email: string; invitationId: string }): Promise<InviteSendResult>;
}

export class InviteDeliveryError extends Error {
  constructor() {
    super("invite_delivery_failed");
    this.name = "InviteDeliveryError";
  }
}

/**
 * Where the invite (or magic-link) email sends the person: the web app's /auth/confirm handler, which
 * verifies the one-time token and then opens the accept page (docs/api.md, "Supabase setup"). The email
 * template appends `&token_hash=…&type=…`, so this URL always carries a query string.
 */
export function invitationRedirectUrl(appUrl: string, invitationId: string): string {
  const next = `/accept-invitation?invitationId=${encodeURIComponent(invitationId)}`;
  return `${appUrl.replace(/\/+$/, "")}/auth/confirm?next=${encodeURIComponent(next)}`;
}

/** Server-only: uses SUPABASE_SERVICE_ROLE_KEY for the Auth Admin API and nothing else. */
export function createSupabaseInviteMailer(opts: {
  supabaseUrl: string;
  serviceRoleKey: string;
  appUrl: string;
}): InviteMailer {
  const admin = createClient(opts.supabaseUrl, opts.serviceRoleKey, {
    auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false },
  });

  return {
    async sendInvite({ email, invitationId }) {
      const redirectTo = invitationRedirectUrl(opts.appUrl, invitationId);
      const { error } = await admin.auth.admin.inviteUserByEmail(email, { redirectTo });
      if (!error) return "sent";
      // An existing Supabase user can't be "invited" again: send them a magic sign-in link to the same
      // accept page instead (never creates a user).
      if (
        error.status === 422 ||
        /already been registered|already registered|email_exists/i.test(
          `${error.code ?? ""} ${error.message}`,
        )
      ) {
        const otp = await admin.auth.signInWithOtp({
          email,
          options: { shouldCreateUser: false, emailRedirectTo: redirectTo },
        });
        if (otp.error) throw new InviteDeliveryError();
        return "existing_user";
      }
      throw new InviteDeliveryError();
    },
  };
}
