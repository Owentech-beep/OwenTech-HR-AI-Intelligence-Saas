/**
 * Security headers for the BUILT web app (threat T17, Technical Spec §12). One source of truth: `vite preview`
 * sends them (vite.config.ts), so the E2E journeys run under them, and the host copies them in M10.
 *
 * The Content-Security-Policy allows only what the app really uses:
 * - scripts, styles, fonts and images from the app itself (fonts are bundled by Fontsource, no CDN). Vite
 *   inlines the smallest font subsets into the CSS as data: URLs, so fonts may also be data: (a font can't run
 *   code; found by the E2E CSP check);
 * - network calls to our API and to Supabase (sign-in, and uploads to API-signed storage targets);
 * - nothing may frame the app (clickjacking), no plugins, and forms and <base> stay on the app's own origin.
 * React and Motion set styles through the DOM (CSSOM), which CSP allows; no inline <script> or <style> tags
 * are needed, so 'unsafe-inline' and 'unsafe-eval' are never granted.
 * The dev server (`npm run dev`) is NOT covered: Vite's hot reload injects inline styles.
 */

export interface SecurityHeaderOptions {
  /** VITE_API_URL: where the browser calls our API. */
  apiUrl: string;
  /** VITE_SUPABASE_URL: Supabase Auth and Storage. Optional: without it sign-in is off and no call is allowed. */
  supabaseUrl?: string;
}

/** The origin (scheme://host:port) of a configured URL; rejects anything that isn't plain http(s). */
export function originOf(url: string, name: string): string {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error(`${name} is not a valid URL`);
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new Error(`${name} must be an http(s) URL`);
  }
  return parsed.origin;
}

function isLocal(origin: string): boolean {
  const host = new URL(origin).hostname;
  return host === "localhost" || host === "127.0.0.1" || host === "[::1]";
}

export function contentSecurityPolicy({ apiUrl, supabaseUrl }: SecurityHeaderOptions): string {
  const api = originOf(apiUrl, "VITE_API_URL");
  const supabase = supabaseUrl ? originOf(supabaseUrl, "VITE_SUPABASE_URL") : undefined;
  const connect = ["'self'", api, ...(supabase && supabase !== api ? [supabase] : [])];
  // Outside local testing every origin must be https; then the browser also upgrades any stray http link.
  const allLocalOrHttps = [api, supabase].every((o) => !o || o.startsWith("https:") || isLocal(o));
  if (!allLocalOrHttps)
    throw new Error("VITE_API_URL and VITE_SUPABASE_URL must use https outside localhost");
  const deployed = [api, supabase].every((o) => !o || !isLocal(o));

  const directives: [string, ...string[]][] = [
    ["default-src", "'self'"],
    ["script-src", "'self'"],
    ["style-src", "'self'"],
    ["font-src", "'self'", "data:"],
    ["img-src", "'self'", "data:"],
    ["connect-src", ...connect],
    ["object-src", "'none'"],
    ["base-uri", "'self'"],
    ["form-action", "'self'"],
    ["frame-ancestors", "'none'"],
    ["frame-src", "'none'"],
    ["worker-src", "'none'"],
  ];
  if (deployed) directives.push(["upgrade-insecure-requests"]);
  return directives.map((d) => d.join(" ")).join("; ");
}

/**
 * Every header the web host sends with the app's pages and files. Render's static site sends exactly these:
 * `render.yaml` is generated from this function (`npm run render:blueprint`, M10).
 */
export function securityHeaders(options: SecurityHeaderOptions): Record<string, string> {
  const csp = contentSecurityPolicy(options);
  // Deployed (https) only: browsers then refuse plain http for the site for a year. Never on localhost, where
  // it would stick to the developer's browser.
  const hsts: Record<string, string> = csp.includes("upgrade-insecure-requests")
    ? { "Strict-Transport-Security": "max-age=31536000" }
    : {};
  return {
    "Content-Security-Policy": csp,
    ...hsts,
    "X-Content-Type-Options": "nosniff",
    // Older browsers that don't know frame-ancestors.
    "X-Frame-Options": "DENY",
    // Links out (e.g. a sales mailto/https link) never carry our paths, which can hold ids.
    "Referrer-Policy": "strict-origin-when-cross-origin",
    "Permissions-Policy": "camera=(), microphone=(), geolocation=(), payment=(), usb=()",
    "Cross-Origin-Opener-Policy": "same-origin",
  };
}
