import { z } from "zod";

/**
 * Public price list (spec §9: prices and limits live in plan_catalog, not in the UI). Money is a decimal
 * string exactly as stored (numeric), never a float.
 */
export const decimalStringSchema = z.string().regex(/^\d+(\.\d{1,2})?$/);

export const publicPlanSchema = z.object({
  code: z.string().regex(/^[a-z][a-z0-9_]*$/),
  version: z.number().int().min(1),
  name: z.string(),
  monthlyFeeZar: decimalStringSchema,
  onboardingFeeZar: decimalStringSchema.nullable(),
  employeeSeatCap: z.number().int().nonnegative().nullable(),
  monthlyAiUnitAllowance: z.number().int().nonnegative(),
  /** "draft" = launch pricing still being validated with pilot customers. */
  status: z.enum(["draft", "active"]),
});
export type PublicPlan = z.infer<typeof publicPlanSchema>;

export const publicPlansResponseSchema = z.object({
  currency: z.literal("ZAR"),
  plans: z.array(publicPlanSchema),
});
export type PublicPlansResponse = z.infer<typeof publicPlansResponseSchema>;
