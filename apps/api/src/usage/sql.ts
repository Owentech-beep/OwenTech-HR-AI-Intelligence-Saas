import { sql } from "drizzle-orm";
import type { Executor } from "../db/client";
import type { ModelPrice } from "../ai/pricing";
import type { UsageEventInput } from "../assistant/types";

/**
 * Metering SQL shared by the assistant (M5), the admin test search (M7) and the worker's document embeddings
 * (M7). The 0016 trigger stamps every row with the unit rate in force and its standard units, so callers never
 * compute or send units. Raw SQL: the INSERT grants are column-scoped (policies 0004, 0006).
 */

export async function insertUsageEvent(
  tx: Executor,
  companyId: string,
  userId: string | null,
  e: UsageEventInput,
): Promise<void> {
  await tx.execute(sql`insert into public.usage_events
      (company_id, user_id, event_type, provider, model_id, ai_model_price_id, input_tokens, output_tokens,
       cache_read_tokens, cache_write_tokens, estimated_cost_usd, estimated_cost_zar, latency_ms, outcome,
       idempotency_key)
    values (${companyId}, ${userId}, ${e.eventType}, ${e.provider}, ${e.modelId}, ${e.priceId}, ${e.inputTokens},
            ${e.outputTokens}, ${e.cacheReadTokens}, ${e.cacheWriteTokens}, ${e.costUsd}::numeric,
            ${e.costZar}::numeric, ${e.latencyMs}, ${e.outcome}, ${e.idempotencyKey})`);
}

/** Price rows in effect at `at` for this provider: the newest version of each model. */
export async function selectActivePrices(
  tx: Executor,
  provider: ModelPrice["provider"],
  at: Date,
): Promise<ModelPrice[]> {
  const r = (await tx.execute(
    sql`select distinct on (model_id) id, provider, model_id, input_usd_per_mtok::text as input_usd_per_mtok,
               output_usd_per_mtok::text as output_usd_per_mtok,
               cache_read_usd_per_mtok::text as cache_read_usd_per_mtok,
               cache_write_usd_per_mtok::text as cache_write_usd_per_mtok, usd_zar_rate::text as usd_zar_rate
        from public.ai_model_prices
        where provider = ${provider} and effective_from <= ${at.toISOString()}::timestamptz
          and (effective_to is null or effective_to > ${at.toISOString()}::timestamptz)
        order by model_id, effective_from desc`,
  )) as unknown as {
    id: string;
    provider: ModelPrice["provider"];
    model_id: string;
    input_usd_per_mtok: string;
    output_usd_per_mtok: string;
    cache_read_usd_per_mtok: string;
    cache_write_usd_per_mtok: string;
    usd_zar_rate: string;
  }[];
  return r.map((x) => ({
    id: x.id,
    provider: x.provider,
    modelId: x.model_id,
    inputUsdPerMtok: x.input_usd_per_mtok,
    outputUsdPerMtok: x.output_usd_per_mtok,
    cacheReadUsdPerMtok: x.cache_read_usd_per_mtok,
    cacheWriteUsdPerMtok: x.cache_write_usd_per_mtok,
    usdZarRate: x.usd_zar_rate,
  }));
}
