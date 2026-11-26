import { CONTACT_CHECK_SYSTEM, CONTACT_CHECK_VERSION, ContactCheckReplySchema, contactCheckPrompt, parseContactCheck, QuotaExceededError, type ContactVerdict, type LlmClient } from "@frameloop/llm";
import { contactOf, judgedBy, type ContactMoment, type ContactPlan } from "@frameloop/shared";
import { END_MARGIN_SEC, extractFrames, probeVideo } from "../media/frames";

/**
 * Gap #6 (docs/GAPS_1126_PLAN.md): the "did the hit land" check (`contact-v1`, packages/llm/src/prompts/contactCheck.ts)
 * on the clips of CONTACT shots only: a planned `spec.contact` or named hit words in the action (`contactOf`); speed
 * alone never makes a shot a contact shot. It looks at a few frames around the motion judge's contact moment
 * (motionJudge.ts `contact`: the flow peak near the planned point, else the plan's point) through the same free judge
 * chain as the clip check (`deps.llm`, purpose "continuity": the same model fallback, cache and budget hooks, and
 * invalid replies recorded raw by the client's onInvalid hook).
 * It never blocks a film: an error, an invalid reply or quota exhaustion = no verdict (recorded with the reason).
 * A "missed" or "passes_through" verdict is ONE soft problem in the retake / best-of decision (takeCheckOf).
 */

/** Seconds around the contact moment the judge sees (5 frames: the prompt asks for 3-5). NOT MEASURED: a start value. */
export const CONTACT_FRAME_OFFSETS = [-0.25, -0.125, 0, 0.125, 0.25];
/** Verdicts that count as a soft take problem (a hit that visibly did not land). "unclear" / "no_reaction" are only recorded. */
export const CONTACT_SOFT_PROBLEMS: readonly NonNullable<ContactVerdict["problem"]>[] = ["missed", "passes_through"];

export interface ContactCheckRecord {
  version: typeof CONTACT_CHECK_VERSION;
  /** what should make contact (the plan's line, or the action line for a hit named in words) */
  what: string;
  /** the motion judge's contact moment (clip seconds) and where it came from */
  contactSec: number;
  source: ContactMoment["source"];
  /** the frames sent, clip seconds */
  frameSec: number[];
  verdict?: ContactVerdict;
  judgeModel?: string;
  judgedBy?: string;
  /** no verdict: why (quota, error, invalid reply); never blocks the clip */
  error?: string;
}

/** What the check needs from the shot_video node's params. */
export interface ContactShotPlan {
  action?: string;
  /** Leftovers L1: a shot_video node carries the plan shot's action as motionPrompt (read when `action` is absent) */
  motionPrompt?: string;
  motion?: string;
  spec?: { contact?: ContactPlan; action?: string };
}

/** Pure: the contact line to check, or undefined when the shot is not a contact shot (never speed alone). */
export function contactToCheck(plan: ContactShotPlan): string | undefined {
  if (plan.motion === "ambient") return undefined; // a living still is not meant to move
  const action = plan.action ?? plan.motionPrompt;
  const c = contactOf(plan.spec, action);
  if (!c) return undefined;
  // a hit named only in words: the whole action line says more than the matched word ("punch")
  return plan.spec?.contact ? c.what : (plan.spec?.action ?? action ?? c.what);
}

/**
 * Pure: the clip seconds of the frames around the contact. The window is shifted (not cut) at the clip's start or end
 * so the judge still gets frames before and after; times are kept within [0, duration - END_MARGIN_SEC], rounded to
 * ms and de-duplicated (a very short clip gives fewer frames).
 */
export function contactFrameSec(contactSec: number, duration: number, offsets: readonly number[] = CONTACT_FRAME_OFFSETS): number[] {
  if (!Number.isFinite(duration) || duration <= 0) throw new Error(`contact frames: bad duration ${duration}`);
  const last = Math.max(0, duration - END_MARGIN_SEC);
  const lo = Math.min(...offsets), hi = Math.max(...offsets);
  const centre = Math.min(Math.max(contactSec, -lo), Math.max(-lo, last - hi));
  const r = (x: number) => Math.round(Math.min(last, Math.max(0, x)) * 1000) / 1000;
  return [...new Set(offsets.map((o) => r(centre + o)))].sort((a, b) => a - b);
}

/** Pure: does this record count as a soft problem for the take? */
export const contactSoftProblem = (r: ContactCheckRecord | null | undefined): boolean =>
  !!r?.verdict?.problem && CONTACT_SOFT_PROBLEMS.includes(r.verdict.problem);

/** One judge call on frames already taken (pure apart from the LLM call). Throws on quota / an invalid reply. */
export async function judgeContactFrames(llm: LlmClient, input: { frames: Buffer[]; frameSec: number[]; peakSec?: number; what: string; projectId?: string; model?: string }): Promise<{ verdict: ContactVerdict; model: string }> {
  const n = input.frames.length;
  const { value, model } = await llm.structured(ContactCheckReplySchema, {
    purpose: "continuity",
    system: CONTACT_CHECK_SYSTEM,
    prompt: contactCheckPrompt({ what: input.what, frameSec: input.frameSec, ...(input.peakSec !== undefined ? { peakSec: input.peakSec } : {}) }),
    images: input.frames.map((data) => ({ mimeType: "image/png", data })),
    ...(input.projectId ? { projectId: input.projectId } : {}),
    ...(input.model ? { model: input.model } : {}),
    check: (v) => (v.frames.length === n ? [] : [`"frames" needs exactly ${n} entries, one per image (got ${v.frames.length})`]),
  });
  return { verdict: parseContactCheck(value, n), model };
}

/**
 * A clip's contact check. undefined = not a contact shot (or no motion reading: nothing to centre on), so nothing is
 * recorded. Otherwise a record: with a verdict, or with the reason there is none. Never throws.
 */
export async function checkClipContact(
  llm: LlmClient,
  video: Buffer,
  plan: ContactShotPlan,
  contact: ContactMoment | undefined,
  opts: { projectId?: string; model?: string; frames?: (video: Buffer, fractions: number[]) => Promise<Buffer[]>; duration?: (video: Buffer) => Promise<number> } = {},
): Promise<ContactCheckRecord | undefined> {
  const what = contactToCheck(plan);
  if (!what || !contact) return undefined;
  const base = { version: CONTACT_CHECK_VERSION, what, contactSec: contact.clipSec, source: contact.source } as const;
  let frameSec: number[] = [];
  try {
    const duration = await (opts.duration ?? (async (v: Buffer) => (await probeVideo(v)).duration))(video);
    frameSec = contactFrameSec(contact.clipSec, duration);
    const frames = await (opts.frames ?? extractFrames)(video, frameSec.map((s) => s / duration));
    const peak = frameSec.find((s) => Math.abs(s - contact.clipSec) < 1e-3);
    const { verdict, model } = await judgeContactFrames(llm, {
      frames, frameSec, what,
      ...(contact.source === "flow" && peak !== undefined ? { peakSec: peak } : {}),
      ...(opts.projectId ? { projectId: opts.projectId } : {}),
      ...(opts.model ? { model: opts.model } : {}),
    });
    return { ...base, frameSec, verdict, judgeModel: model, judgedBy: judgedBy(model) };
  } catch (err) {
    const why = err instanceof QuotaExceededError ? `quota: ${(err as Error).message}` : (err as Error).message;
    return { ...base, frameSec, error: why.slice(0, 300) };
  }
}
