/**
 * Ads gap #8: the in-picture text read-back in the keyframe gate. For a keyframe whose spec.text has a must-read line,
 * one blind vision read (purpose "text_read", prompt textread-v1: the judge is never told the words) and code decides
 * (textProblems in packages/shared/src/inPictureText.ts, labelMatch). A must-read mismatch is a SOFT gate problem: the
 * frame is redrawn within the existing retry budget, and after the last try it is kept, flagged (keepTextFlagged): a
 * film never fails for in-picture text alone. Set-dressing mismatches and malformed judge replies are warnings only.
 * Gap #4 (2026-11-26): the call runs on the judge chain (packages/llm factory.ts CHAIN_JUDGE_PURPOSES: flash ->
 * flash-lite -> Claude; all out = QuotaExceededError -> JudgeQuotaError, the job waits); invalid replies are recorded
 * raw by the client's onInvalid hook (out/llm/replies/<date>.jsonl).
 * Cost: one Flash judge call per such keyframe try, ~$0.003-0.005 (NOT MEASURED).
 */
import { LlmOutputError, TEXT_READ_SYSTEM, textReadPrompt, type LlmClient } from "@frameloop/llm";
import { readBackText, TextReadingSchema, type PlannedText, type TextJudge, type TextReading } from "@frameloop/shared";

export const TEXT_READ_PURPOSE = "text_read";
/** The prefix that makes a text problem soft (isSoftProblem) and lets keepTextFlagged recognise it. */
export const TEXT_PROBLEM_PREFIX = "in-picture text doesn't match the plan: ";

export type TextGateResult = {
  /** must-read mismatches, as gate problems (soft: redraw, never a failed film) */
  problems: string[];
  /** set-dressing misspellings or an unreadable judge reply: shown, never a redraw */
  warnings: string[];
  reading?: TextReading;
  model?: string;
  /** the judge's reply stayed invalid after the repairs (recorded raw in out/llm/replies): the text was not checked */
  unchecked?: true;
};

/** The judge as a TextJudge (one frame, the places to look at). */
export function llmTextJudge(llm: LlmClient, opts: { projectId?: string; model?: string } = {}, seen: { reading?: TextReading; model?: string } = {}): TextJudge {
  return async (frame, places) => {
    const { value, model } = await llm.structured(TextReadingSchema, {
      purpose: TEXT_READ_PURPOSE,
      system: TEXT_READ_SYSTEM,
      prompt: textReadPrompt(places),
      images: [{ mimeType: "image/png", data: frame }],
      ...(opts.projectId ? { projectId: opts.projectId } : {}),
      ...(opts.model ? { model: opts.model } : {}),
    });
    seen.reading = value;
    seen.model = model;
    return value;
  };
}

/** Only shots with a must-read line are read back (set dressing alone never costs a judge call). Pure. */
export const needsTextRead = (text: readonly PlannedText[] | undefined): boolean => !!text?.some((t) => t.mustRead);

/** Read one keyframe's planned text back. No must-read line = no call. Quota errors pass through (the job waits). */
export async function checkInPictureText(judge: TextJudge, frame: Buffer, text: readonly PlannedText[] | undefined, seen: { reading?: TextReading; model?: string } = {}): Promise<TextGateResult> {
  if (!needsTextRead(text)) return { problems: [], warnings: [] };
  try {
    const r = await readBackText(judge, frame, text);
    return { problems: r.hard.map((p) => TEXT_PROBLEM_PREFIX + p), warnings: r.soft.map((p) => `in-picture text (set dressing): ${p}`), ...(seen.reading ? { reading: seen.reading } : {}), ...(seen.model ? { model: seen.model } : {}) };
  } catch (err) {
    if (err instanceof LlmOutputError) return { problems: [], warnings: ["in-picture text could not be read back (malformed judge reply): not checked"], unchecked: true };
    throw err;
  }
}

export const isTextProblem = (p: string) => p.startsWith(TEXT_PROBLEM_PREFIX);

/**
 * After the last try: a keyframe whose ONLY remaining problems are in-picture text is kept, flagged (warnings carry
 * the problems), never a failed shot. Anything else is returned unchanged. Pure.
 */
export function keepTextFlagged<G extends { ok: boolean; problems: string[]; warnings: string[] }>(gate: G, tries: number): G {
  if (gate.ok || !gate.problems.length || !gate.problems.every(isTextProblem)) return gate;
  return { ...gate, ok: true, warnings: [...gate.warnings, `in-picture text still wrong after ${tries} tries: kept, flagged (${gate.problems.map((p) => p.slice(TEXT_PROBLEM_PREFIX.length)).join("; ")})`] };
}

/** The redraw line after a text problem: the must-read words again, letter for letter. Pure; "" without them. */
export function textRetryLine(text: readonly PlannedText[] | undefined): string {
  const must = (text ?? []).filter((t) => t.mustRead);
  return must.length ? ` The writing ${must.map((t) => `"${t.text}"`).join(" and ")} is printed exactly letter for letter, large, crisp, flat to the camera and fully in view, nothing covering it.` : "";
}
