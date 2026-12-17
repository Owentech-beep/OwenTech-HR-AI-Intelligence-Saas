export type FenceTarget = "dev" | "staging" | "local";

export function refOfSupabaseUrl(url: string): string | null;
export function targetOfDatabaseUrl(url: string): { local: true } | { ref: string } | null;
export function stagingRefFromConfig(configPath?: string): string | null;
export function assertAllowedTarget(
  env: Record<string, string | undefined>,
  options: { script: string; stagingRef?: string | null },
): FenceTarget;
