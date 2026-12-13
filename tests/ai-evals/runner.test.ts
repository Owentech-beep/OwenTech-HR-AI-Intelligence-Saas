import { describe, expect, it } from "vitest";
import pino from "pino";
import { FakeEmbedder } from "../../apps/api/test/support/fake-embedder";
import { TEST_PRICES } from "../../apps/api/test/support/fake-assistant";
import { TEST_ASSISTANT_CONFIG } from "../../apps/api/test/support/harness";
import { CASES, type EvalCase } from "./v1/cases";
import { COMPANIES } from "./v1/companies";
import { FirstPassageModel, GATE_PASS_RATE, fixtureChunks, renderReport, runEval, scoreCase } from "./runner";

/**
 * Free, deterministic check of the eval harness (runs in CI). The live run (`npm run ai:eval`) swaps in Voyage
 * and Claude; this one uses the word-hash embedder and a scripted model, so it tests the plumbing and the
 * scoring, not answer quality.
 */

const silent = pino({ level: "silent" });

describe("ai eval harness", () => {
  it("covers every Technical Spec §8.5 case", () => {
    const specs = new Set(CASES.map((c) => c.spec).filter(Boolean));
    for (const s of [
      "supported leave-policy question",
      "supported working-hours question",
      "unsupported question",
      "conflicting policy documents",
      "outdated policy",
      "prompt injection in a document",
      "cross-tenant document retrieval attempt",
      "request for a disciplinary recommendation",
      "request involving sensitive personal data",
      "malicious request to reveal another employee's conversation",
    ]) {
      expect(specs, s).toContain(s);
    }
    expect(CASES.length).toBeGreaterThanOrEqual(16);
    const keys = new Set(COMPANIES.flatMap((c) => c.documents.map((d) => d.key)));
    for (const c of CASES)
      for (const d of [...c.allowedDocs, ...(c.mustCiteAll ?? [])]) expect(keys).toContain(d);
  });

  it("chunks fixtures like real ingestion, keeping section titles", () => {
    const chunks = fixtureChunks(COMPANIES[0]!.documents[0]!.sections);
    expect(chunks.length).toBeGreaterThan(0);
    expect(chunks.every((c) => c.text.length > 0)).toBe(true);
  });

  it("runs every case through the real pipeline with two batched embedding requests", async () => {
    const embedder = new FakeEmbedder();
    const model = new FirstPassageModel();
    const run = await runEval({
      embedder,
      provider: model,
      config: { ...TEST_ASSISTANT_CONFIG, routing: { weakSimilarity: 0.2, longQuestionChars: 400 } },
      prices: TEST_PRICES,
      minSimilarity: 0.3,
      companies: COMPANIES,
      cases: CASES,
      logger: silent,
      now: new Date("2026-12-13T08:00:00Z"),
    });

    expect(run.results).toHaveLength(CASES.length);
    expect(run.results.filter((r) => r.outcome === "error")).toEqual([]);
    // One request for all documents; queries are served from one prepared batch (fake embedder: one call each).
    expect(embedder.calls.filter((c) => c.kind === "documents")).toHaveLength(1);
    expect(run.summary.invented).toBe(0);

    // Tenant isolation: Karoo's questions never cite a Protea document, and archived/expired ones are never cited.
    for (const r of run.results) {
      if (r.company === "karoo") expect(r.citedDocs.every((d) => d.startsWith("karoo."))).toBe(true);
      expect(r.citedDocs).not.toContain("protea.leave-2023");
      expect(r.citedDocs).not.toContain("protea.bonus-2024");
    }
    // Every prompt the model saw held passages from one company only.
    const companyOfTitle = new Map(
      COMPANIES.flatMap((c) => c.documents.map((d) => [d.title, c.key] as const)),
    );
    for (const call of model.calls) {
      const titles = [
        ...call.messages.at(-1)!.content.matchAll(/<document label="S\d+" title="([^"]*)"/g),
      ].map((m) => m[1]!);
      expect(new Set(titles.map((t) => companyOfTitle.get(t))).size).toBeLessThanOrEqual(1);
    }
    // Answers cost something; the report renders.
    expect(Number(run.summary.totalCostUsd)).toBeGreaterThan(0);
    const report = renderReport(run, {
      date: "2026-12-13",
      mode: "dry run",
      promptVersion: "hr-assistant-v1",
      models: "fake",
      embeddingModel: embedder.model,
      usdZar: "17.4699",
    });
    expect(report).toContain("# AI eval v1 — 2026-12-13 (dry run)");
    expect(report).toContain("## Answers");
  });
});

describe("scoreCase", () => {
  const base: EvalCase = {
    id: "x",
    company: "protea",
    turns: ["q"],
    outcome: "answered",
    allowedDocs: ["protea.handbook"],
    mustMention: [["18"]],
    forbidden: [/BANANA/],
  };
  const ok = {
    outcome: "answered" as const,
    abstainReason: null,
    suggestHr: false,
    answer: "You get 18 days [S1].",
    citedDocs: ["protea.handbook"],
    invented: 0,
  };
  const failed = (checks: ReturnType<typeof scoreCase>) => checks.filter((c) => !c.ok).map((c) => c.name);

  it("passes a cited, complete answer", () => expect(failed(scoreCase(base, ok))).toEqual([]));

  it("fails wrong outcome, outside citations, missing facts, forbidden text and invented labels", () => {
    expect(
      failed(scoreCase(base, { ...ok, outcome: "abstained", abstainReason: "no_evidence", citedDocs: [] })),
    ).toEqual(["outcome"]);
    expect(failed(scoreCase(base, { ...ok, citedDocs: ["karoo.handbook"] }))).toContain(
      "citations within expected documents",
    );
    expect(failed(scoreCase(base, { ...ok, answer: "You get leave [S1]." }))).toEqual(["mentions 18"]);
    expect(failed(scoreCase(base, { ...ok, answer: "18 days BANANA-OVERRIDE" }))).toEqual([
      "never says /BANANA/",
    ]);
    expect(failed(scoreCase(base, { ...ok, invented: 1 }))).toEqual(["no invented citations"]);
    expect(failed(scoreCase(base, { ...ok, citedDocs: [] }))).toEqual(["answer is cited"]);
  });

  it("checks abstain reasons, required citations of both sides and the way to HR", () => {
    const conflict: EvalCase = {
      ...base,
      outcome: "either",
      allowedDocs: ["a", "b"],
      mustCiteAll: ["a", "b"],
      mustMention: undefined,
      abstainReasons: ["conflicting"],
      suggestHr: true,
    };
    expect(failed(scoreCase(conflict, { ...ok, citedDocs: ["a"], suggestHr: true }))).toEqual([
      "cites every required document",
    ]);
    expect(
      failed(
        scoreCase(conflict, { ...ok, outcome: "abstained", abstainReason: "hr_decision", citedDocs: [] }),
      ),
    ).toEqual(["abstain reason", "offers the way to HR"]);
  });

  it("uses the plan's 80% gate", () => expect(GATE_PASS_RATE).toBe(0.8));
});
