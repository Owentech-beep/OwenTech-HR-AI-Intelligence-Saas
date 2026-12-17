import { contentSecurityPolicy, originOf, securityHeaders } from "./securityHeaders";

function directives(csp: string): Map<string, string[]> {
  return new Map(
    csp.split("; ").map((d) => {
      const [name, ...values] = d.split(" ");
      return [name!, values];
    }),
  );
}

const deployed = { apiUrl: "https://api.example.test/", supabaseUrl: "https://abc.supabase.example.test" };

describe("contentSecurityPolicy", () => {
  it("allows calls only to the app, the API and Supabase (origins, not paths)", () => {
    const d = directives(contentSecurityPolicy(deployed));
    expect(d.get("connect-src")).toEqual([
      "'self'",
      "https://api.example.test",
      "https://abc.supabase.example.test",
    ]);
  });

  it("never allows inline or eval'd script, and nothing may frame the app", () => {
    const csp = contentSecurityPolicy(deployed);
    expect(csp).not.toContain("unsafe-inline");
    expect(csp).not.toContain("unsafe-eval");
    const d = directives(csp);
    expect(d.get("script-src")).toEqual(["'self'"]);
    expect(d.get("font-src")).toEqual(["'self'", "data:"]);
    expect(d.get("default-src")).toEqual(["'self'"]);
    expect(d.get("frame-ancestors")).toEqual(["'none'"]);
    expect(d.get("object-src")).toEqual(["'none'"]);
    expect(d.get("base-uri")).toEqual(["'self'"]);
    expect(d.get("form-action")).toEqual(["'self'"]);
  });

  it("upgrades insecure requests when deployed, but not for local testing on http://localhost", () => {
    expect(directives(contentSecurityPolicy(deployed)).has("upgrade-insecure-requests")).toBe(true);
    const local = contentSecurityPolicy({
      apiUrl: "http://localhost:3100",
      supabaseUrl: "https://abc.supabase.example.test",
    });
    expect(directives(local).has("upgrade-insecure-requests")).toBe(false);
  });

  it("refuses plain http for a non-local origin, and non-http URLs", () => {
    expect(() => contentSecurityPolicy({ apiUrl: "http://api.example.test" })).toThrow(/https/);
    expect(() => originOf("javascript:alert(1)", "VITE_API_URL")).toThrow(/http\(s\)/);
    expect(() => originOf("not a url", "VITE_API_URL")).toThrow(/valid URL/);
  });

  it("works without Supabase (sign-in off): only the app and the API", () => {
    const d = directives(contentSecurityPolicy({ apiUrl: "https://api.example.test" }));
    expect(d.get("connect-src")).toEqual(["'self'", "https://api.example.test"]);
  });
});

describe("securityHeaders", () => {
  it("adds the standard hardening headers next to the policy", () => {
    const h = securityHeaders(deployed);
    expect(h["X-Content-Type-Options"]).toBe("nosniff");
    expect(h["X-Frame-Options"]).toBe("DENY");
    expect(h["Referrer-Policy"]).toBe("strict-origin-when-cross-origin");
    expect(h["Permissions-Policy"]).toContain("camera=()");
    expect(h["Content-Security-Policy"]).toBe(contentSecurityPolicy(deployed));
  });

  it("tells browsers to stay on https when deployed, never for local testing", () => {
    expect(securityHeaders(deployed)["Strict-Transport-Security"]).toBe("max-age=31536000");
    const local = securityHeaders({ apiUrl: "http://localhost:3100" });
    expect(local).not.toHaveProperty("Strict-Transport-Security");
  });
});
