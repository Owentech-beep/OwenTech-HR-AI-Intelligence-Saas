import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { securityHeaders } from "../../web/src/securityHeaders";
import {
  placeholdersIn,
  renderBlueprint,
  stagingConfigSchema,
  type StagingConfig,
} from "../scripts/deploy/render-blueprint";

const root = join(import.meta.dirname, "..", "..", "..");
const committedConfig = stagingConfigSchema.parse(
  JSON.parse(readFileSync(join(root, "deploy", "staging.json"), "utf8")),
);

const config: StagingConfig = {
  region: "frankfurt",
  tier: "paid",
  branch: "main",
  services: { api: "acme-api-staging", worker: "acme-worker-staging", web: "acme-web-staging" },
  apiUrl: "https://acme-api-staging.example.test",
  webUrl: "https://acme-web-staging.example.test",
  supabaseUrl: "https://abcdefghij0123456789.supabase.co",
};

/** The envVars block of one service, as key → "value" | "secret". */
function envOf(yaml: string, service: string): Map<string, string> {
  const block = yaml.split(/\n(?= {2}- type:)/).find((b) => b.includes(`name: ${service}\n`))!;
  const vars = new Map<string, string>();
  const re = / {6}- key: (\S+)\n {8}(?:value: (.*)|sync: false)/g;
  for (const m of block.matchAll(re)) vars.set(m[1]!, m[2] === undefined ? "secret" : JSON.parse(m[2]));
  return vars;
}

describe("render.yaml (staging Blueprint, M10)", () => {
  it("is up to date with deploy/staging.json and securityHeaders.ts (run `npm run render:blueprint`)", () => {
    const committed = readFileSync(join(root, "render.yaml"), "utf8").replace(/\r\n/g, "\n");
    expect(committed).toBe(renderBlueprint(committedConfig));
  });

  it("sends exactly the web app's security headers on every path", () => {
    const yaml = renderBlueprint(config);
    const expected = securityHeaders({ apiUrl: config.apiUrl, supabaseUrl: config.supabaseUrl });
    for (const [name, value] of Object.entries(expected)) {
      expect(yaml).toContain(
        `      - path: /*\n        name: ${name}\n        value: ${JSON.stringify(value)}\n`,
      );
    }
    expect(yaml.match(/ {6}- path: /g)).toHaveLength(Object.keys(expected).length);
    expect(expected["Content-Security-Policy"]).toContain("upgrade-insecure-requests");
    expect(expected).toHaveProperty("Strict-Transport-Security");
  });

  it("keeps every secret out of the file (sync: false), and never gives Render the owner database login", () => {
    const yaml = renderBlueprint(config);
    const secrets = [
      "DATABASE_URL",
      "SUPABASE_SERVICE_ROLE_KEY",
      "VOYAGE_API_KEY",
      "ANTHROPIC_API_KEY",
      "N8N_INCIDENT_WEBHOOK_URL",
      "N8N_WEBHOOK_SHARED_SECRET",
      "EMAIL_PROVIDER_API_KEY",
      "VITE_SUPABASE_ANON_KEY",
    ];
    for (const service of Object.values(config.services)) {
      for (const [key, value] of envOf(yaml, service)) {
        if (secrets.includes(key)) expect(value, `${service} ${key}`).toBe("secret");
      }
    }
    expect(yaml).not.toContain("MIGRATION_DATABASE_URL");
    expect(yaml).not.toMatch(/postgres(ql)?:\/\//);
  });

  it("runs API and worker as staging with the web app's address, and points the web build at the API", () => {
    const yaml = renderBlueprint(config);
    for (const service of [config.services.api, config.services.worker]) {
      const env = envOf(yaml, service);
      expect(env.get("NODE_ENV")).toBe("staging");
      expect(env.get("APP_URL")).toBe(config.webUrl);
      expect(env.get("SUPABASE_URL")).toBe(config.supabaseUrl);
      expect(env.get("DATABASE_URL")).toBe("secret");
    }
    const web = envOf(yaml, config.services.web);
    expect(web.get("VITE_API_URL")).toBe(config.apiUrl);
    expect(web.get("VITE_SUPABASE_URL")).toBe(config.supabaseUrl);
    // Server-only keys never reach the browser build.
    expect([...web.keys()].filter((k) => k !== "NODE_VERSION").every((k) => k.startsWith("VITE_"))).toBe(
      true,
    );
  });

  it("never deploys on its own: deploys come from the workflow, after migrations", () => {
    const yaml = renderBlueprint(config);
    expect(yaml.match(/autoDeployTrigger: "off"/g)).toHaveLength(3);
    expect(renderBlueprint({ ...config, tier: "free" }).match(/autoDeployTrigger: "off"/g)).toHaveLength(2);
    expect(yaml).not.toMatch(/autoDeploy: /);
  });

  it("refuses production-looking or non-staging names, plain http, unknown regions and unknown fields", () => {
    const bad: unknown[] = [
      { ...config, services: { ...config.services, api: "acme-api-prod-staging" } },
      { ...config, services: { ...config.services, worker: "acme-worker" } },
      { ...config, webUrl: "https://acme-production.example.test" },
      { ...config, apiUrl: "http://acme-api-staging.example.test" },
      { ...config, region: "johannesburg" },
      { ...config, extra: true },
      { ...config, tier: "hobby" },
    ];
    for (const c of bad) expect(stagingConfigSchema.safeParse(c).success, JSON.stringify(c)).toBe(false);
    expect(() => renderBlueprint(bad[0] as StagingConfig)).toThrow();
  });

  it("lists values still holding the placeholder", () => {
    expect(placeholdersIn(config)).toEqual([]);
    expect(placeholdersIn({ ...config, supabaseUrl: "https://replace-me.supabase.co" })).toEqual([
      "supabaseUrl",
    ]);
  });

  it("free tier: no separate worker; the free API runs the background work with the worker's settings", () => {
    const yaml = renderBlueprint({ ...config, tier: "free" });
    expect(yaml).not.toContain(config.services.worker);
    expect(yaml).not.toContain("type: worker");
    expect(yaml).not.toContain("0.5c-512mb");
    expect(yaml).toMatch(new RegExp(`name: ${config.services.api}\\n {4}runtime: node\\n {4}plan: free\\n`));
    const api = envOf(yaml, config.services.api);
    expect(api.get("RUN_WORKER_IN_API")).toBe("true");
    for (const key of ["N8N_INCIDENT_WEBHOOK_URL", "N8N_WEBHOOK_SHARED_SECRET", "EMAIL_PROVIDER_API_KEY"]) {
      expect(api.get(key), key).toBe("secret");
    }
    expect(envOf(yaml, config.services.web).has("RUN_WORKER_IN_API")).toBe(false);
  });

  it("paid tier: a separate paid worker, and the API doesn't run the background work", () => {
    const yaml = renderBlueprint(config);
    expect(yaml.match(/plan: 0\.5c-512mb/g)).toHaveLength(2);
    expect(yaml).toContain(`  - type: worker\n    name: ${config.services.worker}\n`);
    expect(envOf(yaml, config.services.api).has("RUN_WORKER_IN_API")).toBe(false);
  });

  it("staging's committed config is on the free tier in Frankfurt (closest to Supabase eu-west-1)", () => {
    expect(committedConfig.tier).toBe("free");
    expect(committedConfig.region).toBe("frankfurt");
  });
});
