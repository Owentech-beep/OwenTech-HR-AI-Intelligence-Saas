import { z } from "zod";

export const API_V1 = "/api/v1";

export const healthLiveSchema = z.object({
  status: z.literal("ok"),
});

/** Readiness reports dependency status by name only — never config values or errors (spec §7). */
export const healthReadySchema = z.object({
  status: z.enum(["ready", "not_ready"]),
  checks: z.record(z.string(), z.enum(["ok", "fail", "skipped"])),
});

export type HealthLive = z.infer<typeof healthLiveSchema>;
export type HealthReady = z.infer<typeof healthReadySchema>;
