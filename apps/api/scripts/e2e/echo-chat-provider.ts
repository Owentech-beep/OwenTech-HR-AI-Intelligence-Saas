import type { ChatModelProvider, ChatRequest, ChatResult } from "../../src/ai/chat-provider";

/**
 * E2E ONLY (M9): a free, deterministic stand-in for Claude. It answers with the passage it was given:
 * the first sentence of the best passage (S1) that shares a word with the question, cited as [S1]. If no passage
 * shares a word, it abstains. So when a policy document is replaced, the next answer quotes the new text, which
 * is what the "updated answer after re-indexing" journey checks.
 *
 * It never runs in the real API or worker: only apps/api/scripts/e2e-stack.ts uses it.
 */
const DOC = /<document label="(S\d+)"[^>]*>\n([\s\S]*?)\n<\/document>/g;
const QUESTION = /<employee_question>\n([\s\S]*?)\n<\/employee_question>/;

const unescape = (s: string) =>
  s
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
const words = (s: string) => new Set((s.toLowerCase().match(/[a-z]{4,}/g) ?? []).filter((w) => w !== "what"));

export class EchoChatProvider implements ChatModelProvider {
  async generateAnswer(request: ChatRequest): Promise<ChatResult> {
    const turn = request.messages.at(-1)?.content ?? "";
    const question = unescape(QUESTION.exec(turn)?.[1] ?? "");
    const asked = words(question);
    const passages = [...turn.matchAll(DOC)].map((m) => ({ label: m[1]!, text: unescape(m[2]!) }));
    const hit = passages.find((p) => [...words(p.text)].some((w) => asked.has(w)));
    const value = hit
      ? {
          status: "answered",
          answer: `${firstSentence(hit.text)} [${hit.label}]`,
          citations: [hit.label],
          abstain_reason: null,
          suggest_hr_contact: false,
        }
      : {
          status: "abstained",
          answer: "I couldn't find this in your company's documents. Please ask HR.",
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
          inputTokens: Math.ceil(turn.length / 4),
          outputTokens: 40,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
        },
      ],
      latencyMs: 5,
    };
  }
}

function firstSentence(text: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  const sentences = flat.match(/[^.!?]+[.!?]/g) ?? [flat];
  // Prefer a sentence with a number in it (e.g. "18 days"): that's what the journeys look for.
  return (sentences.find((s) => /\d/.test(s)) ?? sentences[0] ?? flat).trim();
}
