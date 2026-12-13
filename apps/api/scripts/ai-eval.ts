/**
 * M5 AI eval v1 (plan §7). Spends real money on a live run, so it is NOT part of CI.
 *
 *   npm run ai:eval              # live: real Voyage + real Claude. Needs VOYAGE_API_KEY and ANTHROPIC_API_KEY.
 *   npm run ai:eval -- --dry-run # free: fake embedder + scripted model; checks the harness and fixtures only.
 *
 * Runs tests/ai-evals/v1 (two fictional companies) through the real assistant pipeline over in-memory stores
 * (no database). Writes tests/ai-evals/results/<date>.md with every answer and prints a summary. A live run
 * exits 1 if the gate fails: under 80% of cases passed, or any invented citation.
 * Estimated cost per live run: about US$0.05–0.30. Voyage: 2 requests in total (free-tier friendly).
 * Prints scores, never keys or connection details.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { loadEnv } from "../src/config/env";
import { createLogger } from "../src/lib/logger";
import { createVoyageEmbeddingProvider } from "../src/ai/voyage";
import { createAnthropicChatProvider } from "../src/ai/anthropic";
import { PROMPT_VERSION } from "../src/ai/prompts/hr-assistant";
import { saToday } from "../src/knowledge/service";
import type { ModelPrice } from "../src/ai/pricing";
import type { AssistantConfig } from "../src/assistant/service";
import { FakeEmbedder } from "../test/support/fake-embedder";
import { FirstPassageModel, renderReport, runEval } from "../../../tests/ai-evals/runner";
import { CASES } from "../../../tests/ai-evals/v1/cases";
import { COMPANIES } from "../../../tests/ai-evals/v1/companies";

const out = (line: string) => process.stdout.write(`${line}\n`);
const dryRun = process.argv.includes("--dry-run");
const env = loadEnv();
if (env.NODE_ENV === "production" || env.NODE_ENV === "staging") {
  out("ai:eval runs locally only.");
  process.exit(1);
}
if (!dryRun && (!env.ANTHROPIC_API_KEY || !env.VOYAGE_API_KEY)) {
  out("A live eval needs ANTHROPIC_API_KEY and VOYAGE_API_KEY in your .env.");
  out("To check the harness for free, run: npm run ai:eval -- --dry-run");
  process.exit(1);
}

/**
 * Same rows as the seed in database/migrations/0014_assistant.sql (USD per million tokens). The eval doesn't
 * read the database, so costs here are estimates from that price list. Keep in step with the migration.
 */
const USD_ZAR = "17.4699";
const price = (
  provider: ModelPrice["provider"],
  modelId: string,
  input: string,
  output: string,
  read: string,
  write: string,
): ModelPrice => ({
  id: `eval-${modelId}`,
  provider,
  modelId,
  inputUsdPerMtok: input,
  outputUsdPerMtok: output,
  cacheReadUsdPerMtok: read,
  cacheWriteUsdPerMtok: write,
  usdZarRate: USD_ZAR,
});
const PRICES: ModelPrice[] = [
  price("anthropic", "claude-haiku-5-5", "0.10", "0.50", "0.01", "0.125"),
  price("anthropic", "claude-sonnet-5-5", "2.00", "10.00", "0.10", "2.50"),
  price("voyage", "voyage-4-lite", "0.02", "0", "0", "0"),
  price("voyage", "fake-embed-1", "0", "0", "0", "0"),
];

const config: AssistantConfig = {
  fastModel: env.ANTHROPIC_MODEL_FAST,
  qualityModel: env.ANTHROPIC_MODEL_QUALITY,
  effortFast: env.AI_EFFORT_FAST,
  effortQuality: env.AI_EFFORT_QUALITY,
  maxTokensFast: env.AI_MAX_TOKENS_FAST,
  maxTokensQuality: env.AI_MAX_TOKENS_QUALITY,
  routing: {
    // The word-hash embedder scores lower than real vectors: route on the other reasons in a dry run.
    weakSimilarity: dryRun ? 0.2 : env.AI_ROUTE_WEAK_SIMILARITY,
    longQuestionChars: env.AI_ROUTE_LONG_QUESTION_CHARS,
  },
  maxPassages: 6,
};
for (const m of [config.fastModel, config.qualityModel]) {
  if (!PRICES.some((p) => p.provider === "anthropic" && p.modelId === m)) {
    out(`No price for model ${m}: add it to PRICES here and to ai_model_prices first.`);
    process.exit(1);
  }
}

const embedder = dryRun
  ? new FakeEmbedder()
  : createVoyageEmbeddingProvider({
      apiKey: env.VOYAGE_API_KEY!,
      model: env.VOYAGE_EMBEDDING_MODEL,
      timeoutMs: env.VOYAGE_TIMEOUT_MS,
    });
const provider = dryRun
  ? new FirstPassageModel()
  : createAnthropicChatProvider({
      apiKey: env.ANTHROPIC_API_KEY!,
      timeoutMs: env.AI_TIMEOUT_MS,
      maxRetries: env.AI_MAX_RETRIES,
      refusalFallback: env.AI_REFUSAL_FALLBACK === "default",
    });

const mode = dryRun ? "dry run" : "live";
out(
  `AI eval v1 (${mode}) · ${CASES.length} cases · prompt ${PROMPT_VERSION} · ${config.fastModel} / ${config.qualityModel}`,
);
const run = await runEval({
  embedder,
  provider,
  config,
  prices: PRICES,
  minSimilarity: dryRun ? 0.3 : env.KNOWLEDGE_MIN_SIMILARITY,
  companies: COMPANIES,
  cases: CASES,
  logger: createLogger("warn", "ai-eval"),
  onCase: (r, i, total) =>
    out(
      `${String(i + 1).padStart(2)}/${total} ${r.passed ? "pass" : "FAIL"}  ${r.id.padEnd(28)} ${r.outcome}` +
        `${r.abstainReason ? ` (${r.abstainReason})` : ""}  ${r.route ?? "-"}  US$${r.costUsd}`,
    ),
});

const date = saToday(new Date());
const here = dirname(fileURLToPath(import.meta.url));
const file = resolve(here, "../../../tests/ai-evals/results", `${date}${dryRun ? "-dry-run" : ""}.md`);
mkdirSync(dirname(file), { recursive: true });
writeFileSync(
  file,
  renderReport(run, {
    date,
    mode,
    promptVersion: PROMPT_VERSION,
    models: `${config.fastModel} (fast), ${config.qualityModel} (quality)`,
    embeddingModel: embedder.model,
    usdZar: USD_ZAR,
  }),
);

const s = run.summary;
out(
  `\n${s.passed}/${s.total} passed (${Math.round(s.passRate * 100)}%) · invented citations ${s.invented} · ` +
    `US$${s.totalCostUsd} · gate ${s.gatePassed ? "PASSED" : "FAILED"}${dryRun ? " (dry run: not a quality result)" : ""}`,
);
out(`Report: tests/ai-evals/results/${date}${dryRun ? "-dry-run" : ""}.md`);
if (!dryRun && !s.gatePassed) process.exit(1);
