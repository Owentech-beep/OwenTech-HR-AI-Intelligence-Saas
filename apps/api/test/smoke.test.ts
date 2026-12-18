import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { pino } from "pino";
import { createApp } from "../src/app";
import { securityHeaders } from "../../web/src/securityHeaders";
import { headerMatches, runSmoke, type SmokeTarget } from "../scripts/deploy/smoke";

const logger = pino({ level: "silent" });
const SUPABASE = "https://abcdefghij0123456789.supabase.co";
const INDEX =
  '<!doctype html><html><head><meta name="app-version" content="9f3a2c1" /></head><body><div id="root"></div><script type="module" src="/assets/index-abc.js"></script></body></html>';

const servers: Server[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => new Promise((r) => s.close(r))));
});

function listen(server: Server, port = 0): Promise<string> {
  servers.push(server);
  return new Promise((resolve) =>
    server.listen(port, "127.0.0.1", () =>
      resolve(`http://127.0.0.1:${(server.address() as AddressInfo).port}`),
    ),
  );
}

interface WebOptions {
  headers?: Record<string, string>;
  /** Simulates a host whose rewrite also swallows built files. */
  rewriteAssets?: boolean;
}

/** A stand-in for Render's static site: headers on every path, index.html for anything that isn't a file. */
async function startWeb(apiUrl: string, opts: WebOptions = {}, port = 0): Promise<string> {
  const headers = opts.headers ?? securityHeaders({ apiUrl, supabaseUrl: SUPABASE });
  return listen(
    createServer((req, res) => {
      for (const [k, v] of Object.entries(headers)) res.setHeader(k, v);
      if (req.url === "/assets/index-abc.js" && !opts.rewriteAssets) {
        res.setHeader("Content-Type", "text/javascript");
        res.end("console.log(1)");
        return;
      }
      res.setHeader("Content-Type", "text/html; charset=utf-8");
      res.end(INDEX);
    }),
    port,
  );
}

/** The real API app (no database): ready check passes, CORS allows `webUrl`. */
async function startApi(webUrl: string, commit?: string): Promise<string> {
  const app = createApp({
    env: { APP_URL: webUrl, NODE_ENV: "test", RENDER_GIT_COMMIT: commit },
    logger,
    readinessChecks: { database: async () => true },
  });
  return listen(createServer(app));
}

/** Web needs the API's address (CSP) and the API the web's (CORS): reserve the web port first. */
async function stack(opts: WebOptions & { commit?: string } = {}): Promise<SmokeTarget> {
  const placeholder = createServer();
  const webUrl = await listen(placeholder);
  await new Promise((r) => placeholder.close(r));
  servers.splice(servers.indexOf(placeholder), 1);
  const apiUrl = await startApi(webUrl, opts.commit);
  await startWeb(apiUrl, opts, Number(new URL(webUrl).port));
  return { apiUrl, webUrl, supabaseUrl: SUPABASE };
}

const failed = (results: Awaited<ReturnType<typeof runSmoke>>) =>
  results.filter((r) => !r.ok).map((r) => r.name);

describe("smoke tests (M10) against a local API and a stand-in static host", () => {
  it("pass when everything is as deployed", async () => {
    const target = await stack({ commit: "9f3a2c1b0e4d5a6b7c8d9e0f1a2b3c4d5e6f7a8b" });
    const results = await runSmoke({ ...target, expectVersion: "9f3a2c1" });
    expect(failed(results)).toEqual([]);
    expect(results).toHaveLength(9);
  });

  it("fail when the API admits a different web origin than the one deployed", async () => {
    const apiUrl = await startApi("https://some-other-web.example");
    const webUrl = await startWeb(apiUrl);
    const results = await runSmoke({ apiUrl, webUrl, supabaseUrl: SUPABASE });
    expect(failed(results)).toEqual(["CORS allows the web app's origin"]);
  });

  it("fail when a different commit is live", async () => {
    const target = await stack({ commit: "1111111aaaa" });
    const results = await runSmoke({ ...target, expectVersion: "2222222" });
    expect(failed(results)).toEqual(["API is alive (/health/live)", "Web app is on the expected commit"]);
  });

  it("fail when a security header is missing, naming it", async () => {
    const apiUrl = await startApi("http://placeholder.invalid");
    const all = securityHeaders({ apiUrl, supabaseUrl: SUPABASE });
    const withoutFrameOptions = Object.fromEntries(
      Object.entries(all).filter(([k]) => k !== "X-Frame-Options"),
    );
    const webUrl = await startWeb(apiUrl, { headers: withoutFrameOptions });
    const r = (await runSmoke({ apiUrl, webUrl, supabaseUrl: SUPABASE })).find((x) =>
      x.name.startsWith("Web app loads"),
    );
    expect(r?.ok).toBe(false);
    expect(r?.detail).toBe("missing or different: X-Frame-Options");
  });

  it("fail when the single-page rewrite also swallows the app's code files", async () => {
    const target = await stack({ rewriteAssets: true });
    expect(failed(await runSmoke(target))).toContain(
      "App code is served as JavaScript, not rewritten to the page",
    );
  });

  it("compares HSTS by strength and every other header exactly", () => {
    const ours = "max-age=31536000";
    const hsts = "Strict-Transport-Security";
    expect(headerMatches(hsts, ours, ours)).toBe(true);
    expect(headerMatches(hsts, ours, "max-age=315360000; includeSubdomains; preload")).toBe(true);
    expect(headerMatches(hsts, ours, 'max-age="31536000"')).toBe(true);
    expect(headerMatches(hsts, ours, "max-age=31535999")).toBe(false);
    expect(headerMatches(hsts, ours, "max-age=0")).toBe(false);
    expect(headerMatches(hsts, ours, "includeSubDomains")).toBe(false);
    expect(headerMatches(hsts, ours, "max-age=abc")).toBe(false);
    expect(headerMatches(hsts, ours, null)).toBe(false);
    expect(headerMatches(hsts, `${ours}; includeSubDomains`, "max-age=63072000")).toBe(false);
    expect(headerMatches("X-Frame-Options", "DENY", "SAMEORIGIN")).toBe(false);
    expect(headerMatches("X-Frame-Options", "DENY", "deny")).toBe(false);
  });

  it("fail cleanly when the API can't be reached", async () => {
    const results = await runSmoke({
      apiUrl: "http://127.0.0.1:1",
      webUrl: "http://127.0.0.1:1",
      supabaseUrl: SUPABASE,
    });
    expect(results.every((r) => !r.ok)).toBe(true);
  });
});
