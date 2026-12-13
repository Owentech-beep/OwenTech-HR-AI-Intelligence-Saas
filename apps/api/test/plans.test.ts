import { describe, expect, it } from "vitest";
import request from "supertest";
import { pino } from "pino";
import { errorEnvelopeSchema, publicPlansResponseSchema, type PublicPlan } from "@owentech/shared";
import { createApp } from "../src/app";
import type { PlansStore } from "../src/plans/plans";

const logger = pino({ level: "silent" });
const env = { APP_URL: "http://localhost:5173", NODE_ENV: "test" as const };

const ESSENTIAL: PublicPlan = {
  code: "essential",
  version: 1,
  name: "Essential",
  monthlyFeeZar: "2999.00",
  onboardingFeeZar: "7500.00",
  employeeSeatCap: 50,
  monthlyAiUnitAllowance: 1000,
  status: "draft",
};

describe("GET /api/v1/plans (public price list)", () => {
  it("returns the plans without authentication, cacheable for five minutes", async () => {
    const store: PlansStore = { listPublicPlans: async () => [ESSENTIAL] };
    const res = await request(createApp({ env, logger, plans: store })).get("/api/v1/plans");
    expect(res.status).toBe(200);
    expect(publicPlansResponseSchema.parse(res.body)).toEqual({ currency: "ZAR", plans: [ESSENTIAL] });
    expect(res.headers["cache-control"]).toBe("public, max-age=300");
  });

  it("answers a store failure with the generic error envelope (no details leaked)", async () => {
    const store: PlansStore = {
      listPublicPlans: async () => {
        throw new Error("connection refused at db.internal:5432");
      },
    };
    const res = await request(createApp({ env, logger, plans: store })).get("/api/v1/plans");
    expect(res.status).toBe(500);
    const body = errorEnvelopeSchema.parse(res.body);
    expect(JSON.stringify(body)).not.toContain("db.internal");
  });

  it("is not mounted when no store is configured", async () => {
    const res = await request(createApp({ env, logger })).get("/api/v1/plans");
    expect(res.status).toBe(404);
  });
});
