import { z } from "zod";

export const API_V1 = "/api/v1";

export const healthLiveSchema = z.object({
  status: z.literal("ok"),
  /** M10: the deployed commit (7 hex characters) when the host reports one; nothing else about the build. */
  version: z
    .string()
    .regex(/^[0-9a-f]{7}$/)
    .optional(),
});

/** Readiness reports dependency status by name only — never config values or errors (spec §7). */
export const healthReadySchema = z.object({
  status: z.enum(["ready", "not_ready"]),
  checks: z.record(z.string(), z.enum(["ok", "fail", "skipped"])),
});

export type HealthLive = z.infer<typeof healthLiveSchema>;
export type HealthReady = z.infer<typeof healthReadySchema>;
