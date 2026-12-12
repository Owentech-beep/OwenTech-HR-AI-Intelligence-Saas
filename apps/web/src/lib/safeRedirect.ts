/**
 * Where to go after an email link or sign-in. Only a path on THIS site is allowed (no scheme, no host,
 * no protocol-relative `//evil.example`, no backslash tricks), so a crafted link can't send someone to a
 * look-alike site after they sign in. Anything else falls back to `/`.
 */
export function safeNextPath(value: unknown, fallback = "/"): string {
  if (typeof value !== "string" || value.length === 0 || value.length > 512) return fallback;
  if (!value.startsWith("/") || value.startsWith("//") || value.startsWith("/\\")) return fallback;
  // Control characters (e.g. tab/newline) are stripped by browsers in URLs and can hide a `//`.
  for (const ch of value) {
    const code = ch.charCodeAt(0);
    if (code < 0x20 || code === 0x7f || ch === "\\") return fallback;
  }
  try {
    const base = "https://app.invalid";
    const url = new URL(value, base);
    if (url.origin !== base) return fallback;
    return `${url.pathname}${url.search}${url.hash}`;
  } catch {
    return fallback;
  }
}

/** The /auth/confirm URL Supabase emails link to; the email template appends `&token_hash=…&type=…`. */
export function authConfirmUrl(origin: string, nextPath: string): string {
  return `${origin}/auth/confirm?next=${encodeURIComponent(safeNextPath(nextPath))}`;
}

export function acceptInvitationPath(invitationId: string): string {
  return `/accept-invitation?invitationId=${encodeURIComponent(invitationId)}`;
}
