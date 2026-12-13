import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openRollbackDatabase, skipReason, type RollbackDb } from "./db-support";
import { PgPlansStore } from "../../src/plans/plans";

/**
 * Public price list on Postgres (dev database, one transaction, rolled back): read anonymously as app_api,
 * money as exact decimal strings, retired and future versions hidden, newest version per plan only.
 */
const reason = skipReason();
if (reason) console.warn(reason);

describe.skipIf(!!reason)("plans price list on Postgres (dev database, rolled back)", () => {
  let db: RollbackDb;
  let store: PgPlansStore;

  beforeAll(async () => {
    db = await openRollbackDatabase();
    store = new PgPlansStore(db.database);
  });
  afterAll(async () => {
    await db?.rollback();
  });

  it("lists the seeded plans cheapest first with decimal-string prices", async () => {
    const plans = await store.listPublicPlans();
    const codes = plans.map((p) => p.code);
    expect(codes.slice(0, 3)).toEqual(["essential", "professional", "business"]);
    const essential = plans.find((p) => p.code === "essential");
    expect(essential?.monthlyFeeZar).toMatch(/^\d+\.\d{2}$/);
    expect(typeof essential?.monthlyAiUnitAllowance).toBe("number");
  });

  it("shows only the newest current version and hides retired or future plans", async () => {
    await db.conn`insert into public.plan_catalog
      (code, version, name, monthly_fee_zar, monthly_ai_unit_allowance, status)
      values ('essential', 99, 'Essential v99', 3499.00, 1200, 'active')`;
    await db.conn`insert into public.plan_catalog
      (code, version, name, monthly_fee_zar, monthly_ai_unit_allowance, status)
      values ('legacy_it', 1, 'Legacy', 100.00, 10, 'retired')`;
    await db.conn`insert into public.plan_catalog
      (code, version, name, monthly_fee_zar, monthly_ai_unit_allowance, status, active_from)
      values ('future_it', 1, 'Future', 200.00, 10, 'active', now() + interval '30 days')`;

    const plans = await store.listPublicPlans();
    const essential = plans.filter((p) => p.code === "essential");
    expect(essential).toHaveLength(1);
    expect(essential[0]).toMatchObject({ version: 99, monthlyFeeZar: "3499.00", status: "active" });
    expect(plans.some((p) => p.code === "legacy_it")).toBe(false);
    expect(plans.some((p) => p.code === "future_it")).toBe(false);
  });
});
