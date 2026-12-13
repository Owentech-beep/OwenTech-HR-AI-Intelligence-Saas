import { Router } from "express";
import { sql } from "drizzle-orm";
import type { PublicPlan, PublicPlansResponse } from "@owentech/shared";
import type { Database } from "../db/client";
import { withPublic } from "../db/scoped";

export interface PlansStore {
  listPublicPlans(): Promise<PublicPlan[]>;
}

interface PlanRow {
  code: string;
  version: number;
  name: string;
  monthly_fee_zar: string;
  onboarding_fee_zar: string | null;
  employee_seat_cap: number | null;
  monthly_ai_unit_allowance: number;
  status: "draft" | "active";
}

/** Newest current version of each plan that isn't retired, cheapest first. */
export class PgPlansStore implements PlansStore {
  constructor(private readonly database: Database) {}

  listPublicPlans(): Promise<PublicPlan[]> {
    return withPublic(this.database, async (tx) => {
      const rows = (await tx.execute(sql`
        select * from (
          select distinct on (code)
                 code, version, name, monthly_fee_zar::text as monthly_fee_zar,
                 onboarding_fee_zar::text as onboarding_fee_zar, employee_seat_cap,
                 monthly_ai_unit_allowance, status
            from public.plan_catalog
           where status in ('draft', 'active')
             and (active_from is null or active_from <= now())
             and (active_to is null or active_to > now())
           order by code, version desc
        ) p
        order by monthly_fee_zar::numeric, code
      `)) as unknown as PlanRow[];
      return rows.map((r) => ({
        code: r.code,
        version: r.version,
        name: r.name,
        monthlyFeeZar: r.monthly_fee_zar,
        onboardingFeeZar: r.onboarding_fee_zar,
        employeeSeatCap: r.employee_seat_cap,
        monthlyAiUnitAllowance: r.monthly_ai_unit_allowance,
        status: r.status,
      }));
    });
  }
}

/** GET /api/v1/plans — public price list for the marketing site. No authentication, no tenant data. */
export function plansRouter(store: PlansStore): Router {
  const router = Router();
  router.get("/", async (_req, res, next) => {
    try {
      const body: PublicPlansResponse = { currency: "ZAR", plans: await store.listPublicPlans() };
      res.set("Cache-Control", "public, max-age=300");
      res.json(body);
    } catch (err) {
      next(err);
    }
  });
  return router;
}
