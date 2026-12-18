import { errorEnvelopeSchema, healthLiveSchema, healthReadySchema } from "@owentech/shared";
import { securityHeaders } from "../../../web/src/securityHeaders";

/**
 * M10 smoke tests for a deployed environment (plan §3): read-only, no sign-in, no data written. They prove the
 * API is up and reaches its database, the web app and its files are served with exactly the tested security
 * headers, deep links work, CORS admits only the web app, and errors carry no internals.
 */

export interface SmokeTarget {
  apiUrl: string;
  webUrl: string;
  supabaseUrl: string;
  /** If set, /health/live must report this commit (7+ hex characters; compared on the first 7). */
  expectVersion?: string;
}

export interface SmokeResult {
  name: string;
  ok: boolean;
  detail: string;
}

type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

/** An origin that is certainly not ours, for the CORS refusal check. */
const FOREIGN_ORIGIN = "https://not-owentech.example";

/** Parses an HSTS value into its max-age (seconds) and lower-cased directive names. */
function parseHsts(value: string): { maxAge: number; directives: Set<string> } | null {
  let maxAge = Number.NaN;
  const directives = new Set<string>();
  for (const part of value.split(";")) {
    const [rawName, rawValue] = part.split("=");
    const name = (rawName ?? "").trim().toLowerCase();
    if (!name) continue;
    directives.add(name);
    if (name === "max-age") maxAge = Number((rawValue ?? "").trim().replace(/^"|"$/g, ""));
  }
  return Number.isInteger(maxAge) && maxAge >= 0 ? { maxAge, directives } : null;
}

/**
 * Every header must be exactly the tested value, except Strict-Transport-Security: Render replaces it on
 * *.onrender.com with its own (10 years, includeSubdomains, preload). A stronger HSTS passes: at least our
 * max-age, with every directive ours has. A weaker or missing one still fails.
 */
export function headerMatches(name: string, expected: string, actual: string | null): boolean {
  if (actual === expected) return true;
  if (actual === null || name.toLowerCase() !== "strict-transport-security") return false;
  const want = parseHsts(expected);
  const got = parseHsts(actual);
  if (!want || !got) return false;
  return got.maxAge >= want.maxAge && [...want.directives].every((d) => got.directives.has(d));
}

export async function runSmoke(target: SmokeTarget, fetchImpl: Fetch = fetch): Promise<SmokeResult[]> {
  const api = new URL(target.apiUrl).origin;
  const web = new URL(target.webUrl).origin;
  const results: SmokeResult[] = [];

  async function check(name: string, fn: () => Promise<string>) {
    try {
      results.push({ name, ok: true, detail: await fn() });
    } catch (err) {
      results.push({ name, ok: false, detail: err instanceof Error ? err.message : String(err) });
    }
  }
  function expect(cond: unknown, message: string): asserts cond {
    if (!cond) throw new Error(message);
  }

  await check("API is alive (/health/live)", async () => {
    const res = await fetchImpl(`${api}/api/v1/health/live`);
    expect(res.status === 200, `status ${res.status}`);
    const body = healthLiveSchema.parse(await res.json());
    if (target.expectVersion) {
      const want = target.expectVersion.toLowerCase().slice(0, 7);
      expect(body.version === want, `running ${body.version ?? "an unknown version"}, expected ${want}`);
    }
    return body.version ? `version ${body.version}` : "no version reported";
  });

  await check("API reaches its database (/health/ready)", async () => {
    const res = await fetchImpl(`${api}/api/v1/health/ready`);
    const body = healthReadySchema.parse(await res.json());
    expect(res.status === 200 && body.status === "ready", `not ready: ${JSON.stringify(body.checks)}`);
    return Object.keys(body.checks).join(", ");
  });

  await check("API errors use the standard envelope, without internals", async () => {
    // Outside /api/v1: inside it, unknown paths ask for sign-in first (401), which proves less here.
    const res = await fetchImpl(`${api}/smoke-test-unknown-route`);
    expect(res.status === 404, `status ${res.status}`);
    const text = await res.text();
    const body = errorEnvelopeSchema.parse(JSON.parse(text));
    expect(!/stack|at \w+ \(|node_modules/i.test(text), "the error body contains internal details");
    return body.error.code;
  });

  await check("CORS allows the web app's origin", async () => {
    const res = await fetchImpl(`${api}/api/v1/health/live`, { headers: { Origin: web } });
    const allowed = res.headers.get("access-control-allow-origin");
    expect(allowed === web, `Access-Control-Allow-Origin is ${allowed ?? "missing"}`);
    return web;
  });

  await check("CORS refuses other origins", async () => {
    const res = await fetchImpl(`${api}/api/v1/health/live`, { headers: { Origin: FOREIGN_ORIGIN } });
    const allowed = res.headers.get("access-control-allow-origin");
    expect(allowed !== FOREIGN_ORIGIN && allowed !== "*", `allows ${allowed}`);
    return "not allowed";
  });

  const expected = securityHeaders({ apiUrl: target.apiUrl, supabaseUrl: target.supabaseUrl });
  let indexHtml = "";

  await check("Web app loads with exactly the tested security headers", async () => {
    const res = await fetchImpl(`${web}/`);
    expect(res.status === 200, `status ${res.status}`);
    expect((res.headers.get("content-type") ?? "").includes("text/html"), "not served as HTML");
    indexHtml = await res.text();
    const wrong = Object.entries(expected)
      .filter(([name, value]) => !headerMatches(name, value, res.headers.get(name)))
      .map(([name]) => name);
    expect(wrong.length === 0, `missing or different: ${wrong.join(", ")}`);
    return `${Object.keys(expected).length} headers`;
  });

  if (target.expectVersion) {
    await check("Web app is on the expected commit", async () => {
      const want = target.expectVersion!.toLowerCase().slice(0, 7);
      const live = /<meta name="app-version" content="([0-9a-f]{7})"/.exec(indexHtml)?.[1];
      expect(live === want, `running ${live ?? "an unknown version"}, expected ${want}`);
      return `version ${live}`;
    });
  }

  await check("Deep links serve the app (single-page fallback)", async () => {
    const res = await fetchImpl(`${web}/assistant/smoke-test`);
    expect(res.status === 200, `status ${res.status}`);
    expect((await res.text()).includes('<div id="root"'), "not the app's page");
    expect(res.headers.get("content-security-policy") === expected["Content-Security-Policy"], "no CSP");
    return "ok";
  });

  await check("App code is served as JavaScript, not rewritten to the page", async () => {
    const src = /<script[^>]+src="([^"]+\.js)"/.exec(indexHtml)?.[1];
    expect(src, "no script found in the page");
    const res = await fetchImpl(new URL(src, `${web}/`).href);
    expect(res.status === 200, `status ${res.status}`);
    const type = res.headers.get("content-type") ?? "";
    expect(/javascript/.test(type), `served as ${type || "unknown type"}`);
    return src;
  });

  return results;
}
