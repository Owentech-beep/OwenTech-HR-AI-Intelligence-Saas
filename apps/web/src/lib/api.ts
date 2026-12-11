import { API_V1, healthLiveSchema, type HealthLive } from "@owentech/shared";

/** Public API base URL (VITE_ values are bundled into the browser — never put secrets here). */
export const API_URL = (import.meta.env.VITE_API_URL as string | undefined) ?? "http://localhost:3000";

export async function fetchHealth(signal?: AbortSignal): Promise<HealthLive> {
  const res = await fetch(`${API_URL}${API_V1}/health/live`, { signal });
  if (!res.ok) throw new Error(`API responded with ${res.status}`);
  return healthLiveSchema.parse(await res.json());
}
