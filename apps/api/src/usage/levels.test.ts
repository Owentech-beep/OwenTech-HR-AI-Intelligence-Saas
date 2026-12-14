import { describe, expect, it } from "vitest";
import { moneyString, percentOf, unitsString, usageLevel } from "./levels";
import { toPlatformCompany, toFeatureMap, unitUsageOf } from "./service";

describe("usageLevel (quota boundary)", () => {
  it("is ok below 80%, warning from 80%, exhausted from 100%", () => {
    expect(usageLevel("0", 1000)).toBe("ok");
    expect(usageLevel("799.9999", 1000)).toBe("ok");
    expect(usageLevel("800", 1000)).toBe("warning");
    expect(usageLevel("990", 1000)).toBe("warning"); // 99%
    expect(usageLevel("999.9999", 1000)).toBe("warning");
    expect(usageLevel("1000", 1000)).toBe("exhausted"); // 100%
    expect(usageLevel("1000.0001", 1000)).toBe("exhausted");
    expect(usageLevel("1010", 1000)).toBe("exhausted"); // 101%
  });

  it("rounds usage to 4 places before comparing (as stored)", () => {
    expect(usageLevel("999.99995", 1000)).toBe("exhausted");
    expect(usageLevel("999.99994", 1000)).toBe("warning");
  });

  it("treats a zero or missing allowance as exhausted, never unlimited", () => {
    expect(usageLevel("0", 0)).toBe("exhausted");
    expect(usageLevel("0", -5)).toBe("exhausted");
    expect(usageLevel("0", 1.5)).toBe("exhausted");
  });

  it("rejects anything that isn't a plain decimal", () => {
    expect(() => usageLevel("-1", 1000)).toThrow();
    expect(() => usageLevel("1e3", 1000)).toThrow();
  });
});

describe("decimal formatting", () => {
  it("normalises units to 4 places, rounding half up", () => {
    expect(unitsString("0")).toBe("0.0000");
    expect(unitsString("12.3")).toBe("12.3000");
    expect(unitsString("850.12345")).toBe("850.1235");
    expect(unitsString("850.12344")).toBe("850.1234");
  });

  it("rounds money to 2 places", () => {
    expect(moneyString("12.345678")).toBe("12.35");
    expect(moneyString("0.004999")).toBe("0.00");
    expect(moneyString("2999")).toBe("2999.00");
  });

  it("gives percentages to one decimal place", () => {
    expect(percentOf("850.1235", "1000")).toBe(85);
    expect(percentOf("1", "3")).toBe(33.3);
    expect(percentOf("2", "3")).toBe(66.7);
    expect(percentOf("0", "0")).toBe(0);
    expect(percentOf("5", "0")).toBe(100);
  });
});

describe("unitUsageOf", () => {
  it("adds paid blocks to the allowance", () => {
    expect(unitUsageOf(1000, 1000, "1500")).toEqual({
      allowance: 1000,
      blockUnits: 1000,
      total: 2000,
      used: "1500.0000",
      percent: 75,
      level: "ok",
    });
  });
});

describe("toFeatureMap", () => {
  it("lists every feature, false unless the plan says true", () => {
    expect(toFeatureMap({ assistant: true })).toEqual({
      assistant: true,
      knowledge: false,
      hr_requests: false,
      email_notifications: false,
      usage_dashboard: false,
    });
  });
});

describe("toPlatformCompany", () => {
  const row = {
    companyId: "8f0c2c1e-0000-4000-8000-000000000000",
    name: "Alpha",
    slug: "alpha",
    companyStatus: "active" as const,
    subscriptionStatus: "active" as const,
    planCode: "essential",
    planName: "Essential",
    planVersion: 1,
    monthlyFeeZar: "2999.00",
    seatCap: 50,
    seatsUsed: 10,
    pendingInvites: 1,
    unitAllowance: 1000,
    blockUnits: 0,
    unitsUsed: "120.5",
    costZar: "14.104284",
    hasOverrides: false,
    periodStart: new Date("2026-11-30T22:00:00Z"),
  };

  it("works out cost as a share of the fee against the 20% guardrail", () => {
    const c = toPlatformCompany(row);
    expect(c.costZar).toBe("14.10");
    expect(c.costPercentOfFee).toBe(0.5);
    expect(c.overGuardrail).toBe(false);
    expect(toPlatformCompany({ ...row, costZar: "600.00" }).overGuardrail).toBe(true); // 20.007% (shown as 20)
    expect(toPlatformCompany({ ...row, costZar: "599.80" }).overGuardrail).toBe(false); // exactly 20.0%
  });

  it("has no plan and no percentage without a subscription", () => {
    const c = toPlatformCompany({ ...row, subscriptionStatus: null, planCode: null, monthlyFeeZar: null });
    expect(c.plan).toBeNull();
    expect(c.costPercentOfFee).toBeNull();
  });
});
