import { describe, expect, it } from "vitest";
import request from "supertest";
import express from "express";
import { pino } from "pino";
import { errorEnvelopeSchema, healthLiveSchema, healthReadySchema } from "@owentech/shared";
import { createApp } from "../src/app";
import { errorHandler } from "../src/middleware/error-handler";
import { requestId } from "../src/middleware/request-context";
import { AppError } from "../src/lib/app-error";
import { healthRouter } from "../src/routes/health";

const logger = pino({ level: "silent" });
const env = { APP_URL: "http://localhost:5173", NODE_ENV: "test" as const };

describe("health endpoints", () => {
  it("GET /api/v1/health/live returns ok", async () => {
    const res = await request(createApp({ env, logger })).get("/api/v1/health/live");
    expect(res.status).toBe(200);
    expect(healthLiveSchema.parse(res.body)).toEqual({ status: "ok" });
  });

  it("GET /api/v1/health/live shows the deployed commit, shortened, when the host sets one (M10)", async () => {
    const sha = "9F3A2C1B0E4D5A6B7C8D9E0F1A2B3C4D5E6F7A8B";
    const app = createApp({ env: { ...env, RENDER_GIT_COMMIT: sha }, logger });
    const res = await request(app).get("/api/v1/health/live");
    expect(healthLiveSchema.parse(res.body)).toEqual({ status: "ok", version: "9f3a2c1" });
  });

  it("GET /api/v1/health/live ignores a commit value that isn't a git hash instead of echoing it", async () => {
    for (const odd of ["", "main", "<script>", "abc12", "9f3a2c1 extra"]) {
      const app = createApp({ env: { ...env, RENDER_GIT_COMMIT: odd }, logger });
      const res = await request(app).get("/api/v1/health/live");
      expect(res.body, odd).toEqual({ status: "ok" });
    }
  });

  it("GET /api/v1/health/ready is ready when all checks pass", async () => {
    const app = createApp({ env, logger, readinessChecks: { database: async () => true } });
    const res = await request(app).get("/api/v1/health/ready");
    expect(res.status).toBe(200);
    expect(healthReadySchema.parse(res.body)).toEqual({ status: "ready", checks: { database: "ok" } });
  });

  it("GET /api/v1/health/ready returns 503 without leaking error details", async () => {
    const app = createApp({
      env,
      logger,
      readinessChecks: {
        database: async () => {
          throw new Error("password authentication failed for user postgres");
        },
      },
    });
    const res = await request(app).get("/api/v1/health/ready");
    expect(res.status).toBe(503);
    expect(res.body).toEqual({ status: "not_ready", checks: { database: "fail" } });
    expect(JSON.stringify(res.body)).not.toContain("password");
  });

  it("GET /api/v1/health/ready reuses one answer for a short while, so a flood can't tie up the database", async () => {
    let t = 0;
    let calls = 0;
    const app = express().use(
      healthRouter(
        {
          database: async () => {
            calls++;
            return true;
          },
        },
        { cacheMs: 2_000, now: () => t },
      ),
    );
    await Promise.all(Array.from({ length: 20 }, () => request(app).get("/ready")));
    expect(calls).toBe(1);
    t = 1_999;
    await request(app).get("/ready");
    expect(calls).toBe(1);
    t = 2_000;
    const res = await request(app).get("/ready");
    expect(res.status).toBe(200);
    expect(calls).toBe(2);
  });
});

describe("request IDs", () => {
  it("generates an X-Request-Id when none is sent", async () => {
    const res = await request(createApp({ env, logger })).get("/api/v1/health/live");
    expect(res.headers["x-request-id"]).toMatch(/^[0-9a-f-]{36}$/);
  });

  it("reuses a well-formed incoming X-Request-Id", async () => {
    const res = await request(createApp({ env, logger }))
      .get("/api/v1/health/live")
      .set("X-Request-Id", "trace-12345678");
    expect(res.headers["x-request-id"]).toBe("trace-12345678");
  });

  it("replaces a malformed incoming X-Request-Id", async () => {
    const res = await request(createApp({ env, logger }))
      .get("/api/v1/health/live")
      .set("X-Request-Id", "<script>alert(1)</script>");
    expect(res.headers["x-request-id"]).not.toContain("script");
  });
});

describe("error envelope", () => {
  it("returns RESOURCE_NOT_FOUND for unknown routes", async () => {
    const res = await request(createApp({ env, logger })).get("/api/v1/nope");
    expect(res.status).toBe(404);
    const body = errorEnvelopeSchema.parse(res.body);
    expect(body.error.code).toBe("RESOURCE_NOT_FOUND");
    expect(body.error.requestId).toBe(res.headers["x-request-id"]);
  });

  it("returns BAD_REQUEST for malformed JSON", async () => {
    const res = await request(createApp({ env, logger }))
      .post("/api/v1/health/live")
      .set("Content-Type", "application/json")
      .send("{not json");
    expect(res.status).toBe(400);
    expect(errorEnvelopeSchema.parse(res.body).error.code).toBe("BAD_REQUEST");
  });

  it("returns PAYLOAD_TOO_LARGE for bodies over the limit", async () => {
    const res = await request(createApp({ env, logger }))
      .post("/api/v1/health/live")
      .set("Content-Type", "application/json")
      .send(JSON.stringify({ text: "x".repeat(150_000) }));
    expect(res.status).toBe(413);
    expect(errorEnvelopeSchema.parse(res.body).error.code).toBe("PAYLOAD_TOO_LARGE");
  });

  function appThatThrows(err: unknown) {
    const app = express();
    app.use(requestId);
    app.get("/boom", () => {
      throw err;
    });
    app.use(errorHandler(logger));
    return app;
  }

  it("hides internal error details and stack traces from the client", async () => {
    const res = await request(appThatThrows(new Error("db host 10.0.0.5 refused connection"))).get("/boom");
    expect(res.status).toBe(500);
    const body = errorEnvelopeSchema.parse(res.body);
    expect(body.error.code).toBe("INTERNAL_ERROR");
    expect(JSON.stringify(res.body)).not.toMatch(/10\.0\.0\.5|stack|at /);
  });

  it("passes through the safe message of an AppError", async () => {
    const res = await request(appThatThrows(new AppError("FORBIDDEN", "You do not have access."))).get(
      "/boom",
    );
    expect(res.status).toBe(403);
    expect(res.body.error).toMatchObject({ code: "FORBIDDEN", message: "You do not have access." });
  });
});

describe("security headers", () => {
  it("sets helmet headers and hides X-Powered-By", async () => {
    const res = await request(createApp({ env, logger })).get("/api/v1/health/live");
    expect(res.headers["x-powered-by"]).toBeUndefined();
    expect(res.headers["x-content-type-options"]).toBe("nosniff");
    expect(res.headers["content-security-policy"]).toBeDefined();
  });

  it("only allows CORS from the configured app origin", async () => {
    const app = createApp({ env, logger });
    const allowed = await request(app).get("/api/v1/health/live").set("Origin", "http://localhost:5173");
    expect(allowed.headers["access-control-allow-origin"]).toBe("http://localhost:5173");
    const other = await request(app).get("/api/v1/health/live").set("Origin", "https://evil.example");
    expect(other.headers["access-control-allow-origin"]).not.toBe("https://evil.example");
  });
});
