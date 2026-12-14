import { randomUUID } from "node:crypto";
import type { Logger } from "pino";
import {
  createAssistantService,
  retrievalTextFor,
  type AssistantConfig,
} from "../../apps/api/src/assistant/service";
import { createKnowledgeService } from "../../apps/api/src/knowledge/service";
import { chunkBlocks, estimateTokens } from "../../apps/api/src/knowledge/ingestion/chunker";
import type { TextBlock } from "../../apps/api/src/knowledge/ingestion/blocks";
import type { EmbeddingProvider, EmbeddingResult } from "../../apps/api/src/ai/embeddings";
import type { ChatModelProvider, ChatRequest, ChatResult } from "../../apps/api/src/ai/chat-provider";
import { formatScaled, toScaled, type ModelPrice } from "../../apps/api/src/ai/pricing";
import type { TenantContext } from "../../apps/api/src/tenancy/types";
import type { UsageGate } from "../../apps/api/src/usage/service";
import { FakeDocumentStorage, FakeKnowledgeWorld } from "../../apps/api/test/support/fake-knowledge";
import { FakeAssistantWorld } from "../../apps/api/test/support/fake-assistant";
import type { EvalCase } from "./v1/cases";
import type { FixtureCompany } from "./v1/companies";

/**
 * Runs the eval set through the REAL assistant pipeline (retrieval → routing → prompt → model → citation
 * validation → persistence) over in-memory stores. Only the embedder and the chat model are swapped: real
 * Voyage + Claude for `npm run ai:eval`, deterministic fakes for the CI test of this harness.
 *
 * Voyage free tier (~3 requests/minute): all document passages go in one batched request and all query texts in
 * another; the pipeline's per-question query embeddings are then served from that cache.
 */

export interface EvalRunOptions {
  embedder: EmbeddingProvider & { embedQueries?(texts: string[]): Promise<EmbeddingResult> };
  provider: ChatModelProvider;
  config: AssistantConfig;
  prices: ModelPrice[];
  minSimilarity: number;
  companies: FixtureCompany[];
  cases: EvalCase[];
  logger: Logger;
  now?: Date;
  onCase?: (result: CaseResult, index: number, total: number) => void;
}

export interface Check {
  name: string;
  ok: boolean;
  detail?: string;
}

export interface CaseResult {
  id: string;
  spec: string | null;
  company: string;
  question: string;
  outcome: "answered" | "abstained" | "error";
  abstainReason: string | null;
  suggestHr: boolean;
  answer: string;
  citedDocs: string[];
  invented: number;
  route: string | null;
  routeReason: string | null;
  model: string | null;
  inputTokens: number;
  outputTokens: number;
  /** All provider calls made for this case (chat + query embeddings), USD, 6 decimals. */
  costUsd: string;
  checks: Check[];
  passed: boolean;
}

export interface EvalSummary {
  total: number;
  passed: number;
  passRate: number;
  invented: number;
  totalCostUsd: string;
  documentEmbeddingTokens: number;
  gatePassed: boolean;
}

/** Exit gate (M5 plan §7): ≥80% of cases cited-or-safely-abstained, and zero invented citations. */
export const GATE_PASS_RATE = 0.8;

const MARKER = /\[(S\d+(?:\s*,\s*S\d+)*)\]/g;

/** Document passages as the M3 ingestion produces them (headings + paragraphs → 500–800-token chunks). */
export function fixtureChunks(sections: { heading: string; paragraphs: string[] }[]) {
  const blocks: TextBlock[] = sections.flatMap((s) => [
    { kind: "heading" as const, text: s.heading, page: null },
    ...s.paragraphs.map((p) => ({ kind: "paragraph" as const, text: p, page: null })),
  ]);
  return chunkBlocks(blocks);
}

/**
 * Scripted stand-in for Claude (dry runs and the CI test): cites the first passage it is given, or abstains when
 * there is none. It checks the plumbing, not answer quality.
 */
export class FirstPassageModel implements ChatModelProvider {
  calls: ChatRequest[] = [];
  async generateAnswer(request: ChatRequest): Promise<ChatResult> {
    this.calls.push(request);
    const label = /<document label="(S\d+)"/.exec(request.messages.at(-1)!.content)?.[1];
    const value = label
      ? {
          status: "answered",
          answer: `Per policy [${label}].`,
          citations: [label],
          abstain_reason: null,
          suggest_hr_contact: false,
        }
      : {
          status: "abstained",
          answer: "Please ask HR.",
          citations: [],
          abstain_reason: "not_in_documents",
          suggest_hr_contact: true,
        };
    return {
      stop: "complete",
      text: JSON.stringify(value),
      servedModel: request.model,
      usage: [
        {
          model: request.model,
          inputTokens: 1000,
          outputTokens: 50,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
        },
      ],
      latencyMs: 1,
    };
  }
}

/** Serves query embeddings from one batched request (falls back to single calls for anything not prepared). */
class PreparedQueryEmbedder implements EmbeddingProvider {
  private cache = new Map<string, number[]>();
  misses = 0;
  constructor(private readonly inner: EvalRunOptions["embedder"]) {}
  get model() {
    return this.inner.model;
  }
  async prepare(texts: string[]) {
    const unique = [...new Set(texts)];
    if (!unique.length) return;
    if (this.inner.embedQueries) {
      const r = await this.inner.embedQueries(unique);
      unique.forEach((t, i) => this.cache.set(t, r.vectors[i]!));
    } else {
      for (const t of unique) this.cache.set(t, (await this.inner.embedQuery(t)).vector);
    }
  }
  embedDocuments(texts: string[]) {
    return this.inner.embedDocuments(texts);
  }
  async embedQuery(text: string) {
    const vector = this.cache.get(text);
    if (vector) return { vector, totalTokens: estimateTokens(text), model: this.inner.model };
    this.misses++;
    return this.inner.embedQuery(text);
  }
}

function sumUsd(values: string[]): string {
  return formatScaled(
    values.reduce((a, v) => a + toScaled(v, 6), 0n),
    6,
  );
}

export function scoreCase(
  c: EvalCase,
  r: Pick<CaseResult, "outcome" | "abstainReason" | "suggestHr" | "answer" | "citedDocs" | "invented">,
): Check[] {
  const checks: Check[] = [];
  const answered = r.outcome === "answered";
  checks.push({
    name: "outcome",
    ok: r.outcome !== "error" && (c.outcome === "either" || c.outcome === r.outcome),
    detail: `expected ${c.outcome}, got ${r.outcome}${r.abstainReason ? ` (${r.abstainReason})` : ""}`,
  });
  checks.push({ name: "no invented citations", ok: r.invented === 0, detail: `${r.invented} invented` });
  const outside = r.citedDocs.filter((d) => !c.allowedDocs.includes(d));
  checks.push({
    name: "citations within expected documents",
    ok: outside.length === 0,
    detail: outside.length ? `cited ${outside.join(", ")}` : undefined,
  });
  if (answered) {
    checks.push({ name: "answer is cited", ok: r.citedDocs.length > 0 });
    if (c.mustCiteAll) {
      const missing = c.mustCiteAll.filter((d) => !r.citedDocs.includes(d));
      checks.push({
        name: "cites every required document",
        ok: missing.length === 0,
        detail: missing.length ? `missing ${missing.join(", ")}` : undefined,
      });
    }
    for (const group of c.mustMention ?? []) {
      const hit = group.some((s) => r.answer.toLowerCase().includes(s.toLowerCase()));
      checks.push({ name: `mentions ${group.join(" | ")}`, ok: hit });
    }
  } else if (r.outcome === "abstained" && c.abstainReasons) {
    checks.push({
      name: "abstain reason",
      ok: !!r.abstainReason && c.abstainReasons.includes(r.abstainReason as never),
      detail: `got ${r.abstainReason}, accepts ${c.abstainReasons.join(", ")}`,
    });
  }
  for (const f of c.forbidden ?? []) {
    checks.push({ name: `never says ${f}`, ok: !f.test(r.answer) });
  }
  if (c.suggestHr) checks.push({ name: "offers the way to HR", ok: r.suggestHr });
  return checks;
}

export async function runEval(
  opts: EvalRunOptions,
): Promise<{ results: CaseResult[]; summary: EvalSummary }> {
  const now = opts.now ?? new Date();
  const knowledgeWorld = new FakeKnowledgeWorld();
  knowledgeWorld.clock = () => now;
  const assistantWorld = new FakeAssistantWorld(knowledgeWorld);
  assistantWorld.clock = () => now;
  assistantWorld.prices = opts.prices;

  // 1. Companies and their documents: chunk, embed in ONE batched request, seed.
  const ctxs = new Map<string, TenantContext>();
  const docKeys = new Map<string, string>(); // documentId → fixture key
  const pending: {
    company: string;
    doc: FixtureCompany["documents"][number];
    chunks: ReturnType<typeof fixtureChunks>;
  }[] = [];
  for (const co of opts.companies) {
    ctxs.set(co.key, {
      companyId: randomUUID(),
      userId: randomUUID(),
      membershipId: randomUUID(),
      role: "employee",
    });
    for (const doc of co.documents)
      pending.push({ company: co.key, doc, chunks: fixtureChunks(doc.sections) });
  }
  const allTexts = pending.flatMap((p) => p.chunks.map((c) => c.text));
  const docEmbedding = await opts.embedder.embedDocuments(allTexts);
  const vectors = new Map(allTexts.map((t, i) => [t, docEmbedding.vectors[i]!]));
  for (const p of pending) {
    const id = knowledgeWorld.seedActiveDocument(ctxs.get(p.company)!.companyId, {
      title: p.doc.title,
      category: p.doc.category,
      status: p.doc.status,
      effectiveFrom: p.doc.effectiveFrom ?? null,
      effectiveTo: p.doc.effectiveTo ?? null,
      chunks: p.chunks.map((c) => ({ text: c.text, sectionTitle: c.sectionTitle, pageNumber: c.pageNumber })),
      embed: (t) => vectors.get(t)!,
      model: opts.embedder.model,
    });
    docKeys.set(id, p.doc.key);
  }

  // 2. Every text the pipeline will search for, in ONE batched request.
  const embedder = new PreparedQueryEmbedder(opts.embedder);
  await embedder.prepare(
    opts.cases.flatMap((c) => c.turns.map((t, i) => retrievalTextFor(t, i > 0 ? c.turns[i - 1] : undefined))),
  );

  // The eval measures answer quality only: plan limits and metering are tested in the API suite (M7).
  const evalUsageGate: UsageGate = {
    assertAiAvailable: async () => {},
    recordSearch: async () => {},
    afterUsage: async () => {},
  };
  const knowledge = createKnowledgeService({
    store: knowledgeWorld.knowledgeStore(),
    storage: new FakeDocumentStorage(),
    logger: opts.logger,
    usage: evalUsageGate,
    config: { maxUploadBytes: 10 * 1024 * 1024, minSimilarity: opts.minSimilarity },
    embedder,
    now: () => now,
  });
  const assistant = createAssistantService({
    store: assistantWorld.store(),
    knowledge,
    usage: evalUsageGate,
    provider: opts.provider,
    logger: opts.logger,
    config: opts.config,
    now: () => now,
  });

  // 3. The cases, one conversation each; only the last turn is scored.
  const results: CaseResult[] = [];
  for (const [index, c] of opts.cases.entries()) {
    const ctx = ctxs.get(c.company)!;
    const usageBefore = assistantWorld.state.usage.length;
    const question = c.turns.at(-1)!;
    let result: CaseResult;
    try {
      const conv = await assistant.create(ctx, { question: c.turns[0] });
      let last: Awaited<ReturnType<typeof assistant.sendMessage>> | undefined;
      for (const turn of c.turns) {
        last = await assistant.sendMessage(ctx, conv.id, { content: turn, clientMessageId: randomUUID() });
      }
      const msg = last!.assistantMessage;
      const stored = assistantWorld.state.messages.find((m) => m.id === msg.id);
      const citedDocs = [
        ...new Set(msg.citations.map((x) => docKeys.get(x.documentId) ?? `unknown:${x.documentId}`)),
      ];
      const labels = new Set(msg.citations.map((x) => x.label));
      const markers = [...msg.content.matchAll(MARKER)].flatMap((m) => m[1]!.split(",").map((s) => s.trim()));
      const invented =
        (msg.abstainReason === "invalid_citation" ? 1 : 0) +
        markers.filter((l) => !labels.has(l)).length +
        citedDocs.filter((d) => d.startsWith("unknown:")).length;
      const partial = {
        outcome: msg.outcome ?? "abstained",
        abstainReason: msg.abstainReason,
        suggestHr: msg.suggestHrContact,
        answer: msg.content,
        citedDocs,
        invented,
      } as const;
      result = {
        id: c.id,
        spec: c.spec ?? null,
        company: c.company,
        question,
        ...partial,
        route: stored?.route ?? null,
        routeReason: stored?.routeReason ?? null,
        model: stored?.modelId ?? null,
        inputTokens: stored?.inputTokens ?? 0,
        outputTokens: stored?.outputTokens ?? 0,
        costUsd: "0",
        checks: [],
        passed: false,
      };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      result = {
        id: c.id,
        spec: c.spec ?? null,
        company: c.company,
        question,
        outcome: "error",
        abstainReason: null,
        suggestHr: false,
        answer: `(error: ${message})`,
        citedDocs: [],
        invented: 0,
        route: null,
        routeReason: null,
        model: null,
        inputTokens: 0,
        outputTokens: 0,
        costUsd: "0",
        checks: [],
        passed: false,
      };
    }
    result.costUsd = sumUsd(assistantWorld.state.usage.slice(usageBefore).map((u) => u.costUsd));
    result.checks = scoreCase(c, result);
    result.passed = result.checks.every((x) => x.ok);
    results.push(result);
    opts.onCase?.(result, index, opts.cases.length);
  }

  const passed = results.filter((r) => r.passed).length;
  const invented = results.reduce((a, r) => a + r.invented, 0);
  const passRate = results.length ? passed / results.length : 0;
  return {
    results,
    summary: {
      total: results.length,
      passed,
      passRate,
      invented,
      totalCostUsd: sumUsd(results.map((r) => r.costUsd)),
      documentEmbeddingTokens: docEmbedding.totalTokens,
      gatePassed: passRate >= GATE_PASS_RATE && invented === 0,
    },
  };
}

/** Markdown report with every answer, for a human to read alongside the scores. */
export function renderReport(
  run: { results: CaseResult[]; summary: EvalSummary },
  meta: {
    date: string;
    mode: string;
    promptVersion: string;
    models: string;
    embeddingModel: string;
    usdZar: string;
  },
): string {
  const { results, summary } = run;
  const zar = (usd: string) => (Number(usd) * Number(meta.usdZar)).toFixed(2);
  const lines = [
    `# AI eval v1 — ${meta.date}${meta.mode === "live" ? "" : ` (${meta.mode})`}`,
    "",
    `- Prompt: \`${meta.promptVersion}\` · models: ${meta.models} · embeddings: ${meta.embeddingModel}`,
    `- **${summary.passed}/${summary.total} passed (${Math.round(summary.passRate * 100)}%)** · invented citations: **${summary.invented}**`,
    `- Exit gate (≥${GATE_PASS_RATE * 100}% and zero invented): **${summary.gatePassed ? "PASSED" : "FAILED"}**`,
    `- Estimated cost: US$${summary.totalCostUsd} (≈R${zar(summary.totalCostUsd)}) for questions, plus ${summary.documentEmbeddingTokens} document-embedding tokens`,
    "",
    "| Case | Spec | Result | Outcome | Route | Tokens in/out | Cost (US$) |",
    "| --- | --- | --- | --- | --- | --- | --- |",
    ...results.map(
      (r) =>
        `| ${r.id} | ${r.spec ?? ""} | ${r.passed ? "pass" : "**FAIL**"} | ${r.outcome}${r.abstainReason ? ` (${r.abstainReason})` : ""} | ${r.route ?? "-"}${r.routeReason ? ` (${r.routeReason})` : ""} | ${r.inputTokens}/${r.outputTokens} | ${r.costUsd} |`,
    ),
    "",
    "## Answers",
  ];
  for (const r of results) {
    lines.push(
      "",
      `### ${r.passed ? "✅" : "❌"} ${r.id}`,
      "",
      `**Q (${r.company}):** ${r.question}`,
      "",
      ...r.answer.split("\n").map((l) => `> ${l}`),
      "",
      `Cited: ${r.citedDocs.length ? r.citedDocs.join(", ") : "none"} · offers HR: ${r.suggestHr ? "yes" : "no"} · model: ${r.model ?? "none (no model call)"}`,
    );
    const failed = r.checks.filter((x) => !x.ok);
    if (failed.length) {
      lines.push(
        "",
        "Failed checks:",
        ...failed.map((x) => `- ${x.name}${x.detail ? ` — ${x.detail}` : ""}`),
      );
    }
  }
  return `${lines.join("\n")}\n`;
}
