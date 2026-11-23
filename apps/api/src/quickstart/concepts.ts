import { CONCEPT_JUDGE_SYSTEM, CONCEPTS_SYSTEM, conceptJudgePrompt, conceptsPrompt, type LlmClient } from "@frameloop/llm";
import { checkConcepts, checkConceptScores, ConceptJudgeSchema, ConceptSetSchema, conceptTotal, pickConcept, type ChatMessage, type ConceptOffer } from "@frameloop/shared";

/**
 * Part 1 Creative Director: 3 concepts from the idea (or, in Script mode, a layer for the user's script), then a
 * judge call scores them; the best total is pre-selected. A judge that fails leaves the concepts unscored (the
 * user still picks; the first one is pre-selected) instead of failing the stage.
 */
export async function developConcepts(llm: Pick<LlmClient, "structured">, input: { text: string; durationSec: number; mode: "idea" | "script"; avoid?: string[]; note?: string; projectId?: string }): Promise<ConceptOffer> {
  const planMode = input.mode;
  const { value } = await llm.structured(ConceptSetSchema, {
    purpose: "concepts", planMode, system: CONCEPTS_SYSTEM, projectId: input.projectId,
    prompt: conceptsPrompt({ text: input.text, durationSec: input.durationSec, mode: input.mode, avoid: input.avoid, note: input.note }),
    check: (v) => checkConcepts(v.concepts),
  });
  const concepts = value.concepts;
  const judged = await llm.structured(ConceptJudgeSchema, {
    purpose: "concept_judge", planMode, system: CONCEPT_JUDGE_SYSTEM, projectId: input.projectId,
    prompt: conceptJudgePrompt({ text: input.text, durationSec: input.durationSec, concepts }),
    check: (v) => checkConceptScores(v.scores, concepts.length),
  }).then((r) => r.value.scores).catch(() => []);
  const scores = [...judged].sort((a, b) => a.index - b.index).map((s) => ({ ...s, total: conceptTotal(s) }));
  return { concepts, scores, selected: scores.length ? pickConcept(scores) : 0, mode: input.mode };
}

/** What a regenerate asks the writer to stay away from: every logline the user already saw on this session. */
export function seenLoglines(offers: (ConceptOffer | undefined)[]): string[] {
  return offers.flatMap((o) => o?.concepts.map((c) => `${c.title}: ${c.logline}`) ?? []).slice(-9);
}

/** The session's first user message (the idea or script and its settings). */
export function firstUser(messages: ChatMessage[]): ChatMessage | undefined {
  return messages.find((m) => m.role === "user");
}

/** Part 1: the open concepts card (the latest one not superseded by a Regenerate). */
export function latestOffer(messages: ChatMessage[]): (ChatMessage & { offer: ConceptOffer }) | undefined {
  return [...messages].reverse().find((m): m is ChatMessage & { offer: ConceptOffer } => m.kind === "concepts" && !m.superseded && !!m.offer);
}

export function supersedeOffers(messages: ChatMessage[]) {
  for (const m of messages) if (m.kind === "concepts" && m.offer?.chosen === undefined && !m.offer?.skipped) m.superseded = true;
}

/** Part 1 (Shayan 2026-11-23): Creative Director concepts are ON by default in Idea mode (an explicit false turns them
 * off); in Script mode they are an optional layer, off unless asked for. */
export function conceptsOn(body: { inputKind?: "idea" | "script"; concepts?: boolean }): boolean {
  return body.concepts ?? body.inputKind !== "script";
}
