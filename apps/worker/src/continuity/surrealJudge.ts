import { QuotaExceededError, SURREAL_CHECK_SYSTEM, SURREAL_CHECK_VERSION, surrealCheckPrompt, type LlmClient } from "@frameloop/llm";
import { checkSurrealReply, judgedBy, SURREAL_FRAME_FRACTIONS, SURREAL_PLANNED_AT, SurrealCheckReplySchema, surrealEventsToCheck, surrealItems, surrealVerdict, type Surreal, type SurrealEventVerdict } from "@frameloop/shared";
import { END_MARGIN_SEC, extractFrames, probeVideo } from "../media/frames";

/**
 * Gap #17 (docs/GAPS_1126_PLAN.md): did the planned mid-shot impossible event (`surrealAppears`) happen in the clip?
 * Frames before and after the planned moment (SURREAL_PLANNED_AT) go through the same free judge chain as the clip check
 * (`deps.llm`, purpose "continuity": model fallback, cache, budget hooks; invalid replies recorded raw by the client's
 * onInvalid hook) with a blind prompt (surreal-v1). Only shots with such an event; a living still has none.
 * It never blocks a film: an error, an invalid reply or quota exhaustion = no verdict (recorded with the reason).
 * A "missing" event is ONE soft problem in the retake / best-of decision (takeCheckOf).
 */
export interface SurrealCheckRecord {
  version: typeof SURREAL_CHECK_VERSION;
  /** the planned events checked (E1, E2, ... in this order) */
  events: { id: string; label: string }[];
  /** the planned moment (clip seconds) and the frames sent */
  plannedSec: number;
  frameSec: number[];
  verdicts?: { id: string; verdict: SurrealEventVerdict; reason: string }[];
  judgeModel?: string;
  judgedBy?: string;
  /** no verdict: why (quota, error, invalid reply); never blocks the clip */
  error?: string;
}

/** What the check needs from the shot_video node's params (its resolved spec carries the surreal elements). */
export interface SurrealShotPlan { motion?: string; spec?: { surreal?: Surreal[] } }

/** Pure: does this record count as a soft problem for the take (a planned event that did not happen)? */
export const surrealSoftProblem = (r: SurrealCheckRecord | null | undefined): boolean => !!r?.verdicts?.some((v) => v.verdict === "missing");

/** Pure: the frame times (clip seconds) within [0, duration - END_MARGIN_SEC], rounded to ms. */
export function surrealFrameSec(duration: number): number[] {
  if (!Number.isFinite(duration) || duration <= 0) throw new Error(`surreal frames: bad duration ${duration}`);
  const last = Math.max(0, duration - END_MARGIN_SEC);
  return SURREAL_FRAME_FRACTIONS.map((f) => Math.round(Math.min(last, f * duration) * 1000) / 1000);
}

/**
 * A clip's surreal-event check. undefined = no planned event in this shot (nothing recorded). Otherwise a record: with
 * verdicts, or with the reason there are none. Never throws.
 */
export async function checkClipSurreal(
  llm: LlmClient,
  video: Buffer,
  plan: SurrealShotPlan,
  opts: { projectId?: string; model?: string; frames?: (video: Buffer, fractions: number[]) => Promise<Buffer[]>; duration?: (video: Buffer) => Promise<number> } = {},
): Promise<SurrealCheckRecord | undefined> {
  const events = surrealEventsToCheck(plan);
  if (!events.length) return undefined;
  const items = surrealItems(events);
  let frameSec: number[] = [];
  let plannedSec = 0;
  try {
    const duration = await (opts.duration ?? (async (v: Buffer) => (await probeVideo(v)).duration))(video);
    plannedSec = Math.round(SURREAL_PLANNED_AT * duration * 1000) / 1000;
    frameSec = surrealFrameSec(duration);
    const frames = await (opts.frames ?? extractFrames)(video, frameSec.map((s) => s / duration));
    const n = frames.length;
    const before = frameSec.filter((s) => s < plannedSec).length;
    const { value, model } = await llm.structured(SurrealCheckReplySchema, {
      purpose: "continuity",
      system: SURREAL_CHECK_SYSTEM,
      prompt: surrealCheckPrompt({ frameSec, items }),
      images: frames.map((data) => ({ mimeType: "image/png", data })),
      ...(opts.projectId ? { projectId: opts.projectId } : {}),
      ...(opts.model ? { model: opts.model } : {}),
      check: (v) => checkSurrealReply(v, items, n),
    });
    const verdicts = items.map((it) => {
      const r = value.items.find((x) => x.id === it.id)!;
      return { id: it.id, verdict: surrealVerdict(r.happened, before), reason: r.reason };
    });
    return { version: SURREAL_CHECK_VERSION, events: items, plannedSec, frameSec, verdicts, judgeModel: model, judgedBy: judgedBy(model) };
  } catch (err) {
    const why = err instanceof QuotaExceededError ? `quota: ${(err as Error).message}` : (err as Error).message;
    return { version: SURREAL_CHECK_VERSION, events: items, plannedSec, frameSec, error: why.slice(0, 300) };
  }
}
