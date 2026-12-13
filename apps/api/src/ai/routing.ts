/**
 * Fast/quality model routing (Technical Spec §8.2 step 9, M5 plan §4.1 step 7). The fast model is the default;
 * the quality model is used when any reason below holds. The decision and its reasons are logged and stored on
 * the assistant message. Thresholds are config values, retuned from eval results.
 */
export type RouteReason = "multi_document" | "weak_evidence" | "long_question";

export interface RoutingConfig {
  /** Best passage similarity below this → quality model (AI_ROUTE_WEAK_SIMILARITY, default 0.45). */
  weakSimilarity: number;
  /** Questions longer than this many characters → quality model (AI_ROUTE_LONG_QUESTION_CHARS, default 400). */
  longQuestionChars: number;
}

export interface RouteDecision {
  route: "fast" | "quality";
  reasons: RouteReason[];
}

export function chooseRoute(
  input: { question: string; passages: { documentId: string; similarity: number }[] },
  config: RoutingConfig,
): RouteDecision {
  const reasons: RouteReason[] = [];
  if (new Set(input.passages.map((p) => p.documentId)).size >= 2) reasons.push("multi_document");
  const best = Math.max(...input.passages.map((p) => p.similarity));
  if (input.passages.length > 0 && best < config.weakSimilarity) reasons.push("weak_evidence");
  if (input.question.length > config.longQuestionChars) reasons.push("long_question");
  return { route: reasons.length > 0 ? "quality" : "fast", reasons };
}
