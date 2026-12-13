/**
 * M4 exit check: retrieval quality spot-check on the synthetic sample handbook (DEV database only).
 *
 *   npm run knowledge:spot-check                 # first company that has active documents
 *   npm run knowledge:spot-check -- <company-id>
 *
 * Runs questions the handbook answers and questions it does not, through the real Voyage embedder and the
 * real tenant-scoped SQL (as app_api, with the company's context), with the threshold switched off so every
 * score is visible. Prints which section ranked first and whether it passes KNOWLEDGE_MIN_SIMILARITY.
 * Prints scores and section titles only, never connection details or keys.
 */
import postgres from "postgres";
import { loadEnv } from "../src/config/env";
import { createDatabase } from "../src/db/client";
import { PgKnowledgeStore } from "../src/knowledge/pg-store";
import { createVoyageEmbeddingProvider } from "../src/ai/voyage";
import { saToday } from "../src/knowledge/service";
import type { TenantContext } from "../src/tenancy/types";

const env = loadEnv();
if (env.NODE_ENV === "production" || env.NODE_ENV === "staging") {
  console.error("knowledge:spot-check is for the dev project only.");
  process.exit(1);
}
const ownerUrl = process.env.MIGRATION_DATABASE_URL;
if (!env.DATABASE_URL || !ownerUrl || !env.VOYAGE_API_KEY) {
  console.error("Needs DATABASE_URL, MIGRATION_DATABASE_URL and VOYAGE_API_KEY in your .env.");
  process.exit(1);
}

/** `expect`: words from the section heading that should rank first, or null = the handbook doesn't say. */
const QUESTIONS: { q: string; expect: string | null }[] = [
  { q: "How many days of annual leave do I get each year?", expect: "Annual leave" },
  { q: "Do I need a doctor's note if I'm off sick on a Monday?", expect: "Sick leave" },
  { q: "Can I work from home some days?", expect: "Remote work" },
  { q: "What time does the working day start and end?", expect: "Working hours" },
  { q: "How much am I paid for overtime on a Sunday?", expect: "Working hours" },
  { q: "How much leave does a father get when his baby is born?", expect: "Parental leave" },
  { q: "My child is ill, can I take paid time off to look after them?", expect: "Family responsibility" },
  { q: "Will the company pay for my meals when I travel for work?", expect: "Expenses" },
  { q: "How much does the company contribute to my pension fund?", expect: null },
  { q: "What is the office wifi password?", expect: null },
  { q: "Who won the last Rugby World Cup?", expect: null },
  { q: "How do I apply for a company car?", expect: null },
];

const owner = postgres(ownerUrl, { max: 1, prepare: false, onnotice: () => {} });
const requested = process.argv[2];
const [company] = await owner<{ company_id: string; user_id: string; membership_id: string }[]>`
  select d.company_id, m.user_id, m.id as membership_id
  from public.knowledge_documents d
  join public.company_memberships m on m.company_id = d.company_id and m.role = 'company_admin'
  where d.status = 'active' ${requested ? owner`and d.company_id = ${requested}` : owner``}
  limit 1`;
await owner.end();
if (!company) {
  console.error("No company with active documents (and a company admin) was found.");
  process.exit(1);
}

const ctx: TenantContext = {
  companyId: company.company_id,
  userId: company.user_id,
  role: "company_admin",
  membershipId: company.membership_id,
};
const database = createDatabase(env.DATABASE_URL);
const store = new PgKnowledgeStore(database);
const embedder = createVoyageEmbeddingProvider({
  apiKey: env.VOYAGE_API_KEY,
  model: env.VOYAGE_EMBEDDING_MODEL,
  timeoutMs: env.VOYAGE_TIMEOUT_MS,
});
const threshold = env.KNOWLEDGE_MIN_SIMILARITY;
/** CLI output (scores and section titles only), like scripts/db-migrate.mjs. */
const out = (line: string) => process.stdout.write(`${line}\n`);
const today = saToday(new Date());

/** The section in a chunk whose heading best matches the expectation (chunks can hold several sections). */
const mentions = (hit: { sectionTitle: string | null; text: string }, expected: string) =>
  `${hit.sectionTitle ?? ""}\n${hit.text}`.toLowerCase().includes(expected.toLowerCase());

let correct = 0;
const answerable: number[] = [];
const unanswerable: number[] = [];
out(`Model ${embedder.model} · threshold ${threshold} · ${QUESTIONS.length} questions\n`);
// One request for all questions: accounts without a payment method get very low Voyage rate limits.
const queryVectors = await embedder.embedQueries(QUESTIONS.map((x) => x.q));
const tokens = queryVectors.totalTokens;
for (const [i, { q, expect }] of QUESTIONS.entries()) {
  const vector = queryVectors.vectors[i]!;
  const hits = await store.asTenant(ctx, (s) =>
    s.searchChunks({ vector, text: q, category: null, limit: 3, minSimilarity: -1, candidates: 40, today }),
  );
  const top = [...hits].sort((a, b) => b.similarity - a.similarity)[0];
  const sim = top?.similarity ?? 0;
  const passes = sim >= threshold;
  let verdict: string;
  if (expect) {
    answerable.push(sim);
    const right = !!top && mentions(top, expect);
    if (right && passes) correct++;
    verdict = right ? (passes ? "OK" : "FOUND but below threshold") : "WRONG passage";
  } else {
    unanswerable.push(sim);
    if (!passes) correct++;
    verdict = passes ? "SHOULD ABSTAIN (passes threshold)" : "OK (abstains)";
  }
  out(
    `${verdict.padEnd(34)} sim ${sim.toFixed(3)}  kw ${top?.keywordMatch ? "y" : "n"}  ` +
      `p${top?.pageNumber ?? "-"} [${top?.sectionTitle ?? "-"}]  ${q}`,
  );
}
const min = (xs: number[]) => (xs.length ? Math.min(...xs) : NaN);
const max = (xs: number[]) => (xs.length ? Math.max(...xs) : NaN);
out(
  `\n${correct}/${QUESTIONS.length} as expected · answerable top similarity ${min(answerable).toFixed(3)}–` +
    `${max(answerable).toFixed(3)} · unanswerable ${min(unanswerable).toFixed(3)}–${max(unanswerable).toFixed(3)}` +
    ` · ~${tokens} query tokens`,
);
await database.close();
