import { checkVideoJudgeReply, UnsupportedInputError, VIDEO_JUDGE_SYSTEM, VideoJudgeReplySchema, videoJudgePrompt, type LlmClient, type VideoJudgeReply } from "@frameloop/llm";
import type { ClipResult, ShotVerdict, VideoFault } from "@frameloop/shared";
import { judgeClipOverTime, judgeShot, type JudgeInput } from "./judge";

/**
 * Harness 1129 item 1 (docs/HARNESS_1129.md): VIDEO_JUDGE=1 (off by default) sends the WHOLE clip, with its sound
 * when it has any, to the judge chain (purpose "continuity": flash -> flash-lite -> Claude, the same quota marks,
 * JUDGE_ON_QUOTA=wait, Claude's daily judge cap, cache and budget hooks; invalid replies are recorded raw in
 * out/llm/replies/<date>.jsonl by the client's onInvalid hook). It replaces only the clip-over-time call (clip-v1,
 * 5 frames); the continuity call against the references stays on frames. Fallback to the frames call when:
 * - the clip is over VIDEO_JUDGE_MAX_MB (inline request limit; base64 adds a third), or
 * - the model that answers cannot take video (Claude, the chain's last link: UnsupportedInputError, before any spend),
 *   or the provider refuses the video part (a 400/413 about the input).
 * Quota (all links out) is NOT a fallback: it propagates, and the job waits as it does today.
 */

export const videoJudgeOn = (env: Record<string, string | undefined> = process.env) => env.VIDEO_JUDGE === "1";
/** Inline video cap: Gemini's inline request limit is ~20 MB and base64 adds a third. NOT MEASURED on real clips. */
export const VIDEO_JUDGE_MAX_MB_DEFAULT = 14;
export function videoJudgeMaxBytes(env: Record<string, string | undefined> = process.env): number {
  const mb = Number(env.VIDEO_JUDGE_MAX_MB);
  return (Number.isFinite(mb) && mb > 0 ? mb : VIDEO_JUDGE_MAX_MB_DEFAULT) * 1024 * 1024;
}

/** What the video call needs besides the bytes (probeVideo + the node's plan). */
export interface VideoMeta { durationSec: number; audio: boolean; cameraMove?: string }

const REFUSED = /\b(400|413)\b|INVALID_ARGUMENT|payload|too large|mime|unsupported/i;

const at = (f: Pick<VideoFault, "start" | "end">) => (Math.abs(f.end - f.start) < 0.05 ? `${f.start.toFixed(1)}s` : `${f.start.toFixed(1)}-${f.end.toFixed(1)}s`);
/** One fault as a problem line ("body_break 2.1-2.8s: ... (fix: ...)"). */
export const faultLine = (f: VideoFault) => `${f.type.replace(/_/g, " ")} ${at(f)}: ${f.what}`.slice(0, 200);

/**
 * Pure: the video judge's faults as a ClipResult, so everything downstream (takeCheckOf, takeAxes, the job record,
 * the stored criteria) reads it as it reads a frames check: hard faults = hard problems, soft = soft. sameKind /
 * bodiesIntact are derived (a hard body_morph / body_break = "no"); `frames` is empty (no frames were described).
 */
export function faultsToClip(faults: VideoFault[], model?: string): ClipResult {
  const hard = faults.filter((f) => f.severity === "hard");
  const first = (t: string) => hard.find((f) => f.type === t);
  const yn = (f: VideoFault | undefined, ok: string) => (f ? { answer: "no" as const, reason: faultLine(f) } : { answer: "yes" as const, reason: ok });
  return {
    frames: [],
    sameKind: yn(first("body_morph"), "no body changes kind (video judge)"),
    bodiesIntact: yn(first("body_break"), "no body splits or merges (video judge)"),
    hard: hard.map(faultLine),
    soft: faults.filter((f) => f.severity === "soft").map(faultLine),
    faults,
    source: "video",
    ...(model ? { model } : {}),
  };
}

/** Pure: the faults folded into the shot verdict, as applyClipCheck does: a hard one makes it red, a soft one amber. */
export function applyVideoFaults<V extends ShotVerdict>(v: V, faults: VideoFault[], model?: string): V & { clip: ClipResult } {
  const clip = faultsToClip(faults, model);
  if (clip.hard.length) return { ...v, clip, score: "red", reason: `clip: ${clip.hard[0]}`.slice(0, 200) };
  if (clip.soft.length && v.score === "green") return { ...v, clip, score: "amber", reason: `clip: ${clip.soft[0]}`.slice(0, 200) };
  return { ...v, clip };
}

/** One video call on the judge chain: the clip as a video/mp4 part, a strict reply, validated (repairs as every judge). */
export async function judgeClipVideo(llm: LlmClient, input: { video: Buffer; meta: VideoMeta; action?: string; projectId?: string; model?: string }): Promise<{ reply: VideoJudgeReply; model: string }> {
  const { value, model } = await llm.structured(VideoJudgeReplySchema, {
    purpose: "continuity",
    system: VIDEO_JUDGE_SYSTEM,
    prompt: videoJudgePrompt({ durationSec: input.meta.durationSec, audio: input.meta.audio, ...(input.action ? { action: input.action } : {}), ...(input.meta.cameraMove ? { cameraMove: input.meta.cameraMove } : {}) }),
    images: [{ mimeType: "video/mp4", data: input.video }],
    projectId: input.projectId,
    ...(input.model ? { model: input.model } : {}),
    check: (v) => checkVideoJudgeReply(v, input.meta.durationSec),
  });
  return { reply: value, model };
}

export interface VideoJudged { verdict: ShotVerdict & { clip?: ClipResult }; path: "video" | "frames"; fallback?: string }

/**
 * The clip judge with VIDEO_JUDGE=1: the continuity call on the frames (references, identity, gaze), then the whole
 * clip for the over-time check; the frames over-time call (clip-v1) when the video cannot go. `input` is the
 * clipJudgeInput (its `clip` plan is required).
 */
export async function judgeClipWithVideo(llm: LlmClient, input: JudgeInput, video: Buffer, meta: VideoMeta, opts: { maxBytes?: number } = {}): Promise<VideoJudged> {
  const { clip, ...continuity } = input;
  if (!clip) return { verdict: await judgeShot(llm, input), path: "frames", fallback: "not a clip" };
  const verdict = await judgeShot(llm, continuity);
  const frames = async (why: string): Promise<VideoJudged> => ({ verdict: await judgeClipOverTime(llm, input, clip, verdict), path: "frames", fallback: why });
  const max = opts.maxBytes ?? videoJudgeMaxBytes();
  if (video.length > max) return frames(`clip is ${(video.length / 1048576).toFixed(1)} MB, over the ${(max / 1048576).toFixed(0)} MB video limit`);
  try {
    const { reply, model } = await judgeClipVideo(llm, { video, meta, action: input.action, ...(input.projectId ? { projectId: input.projectId } : {}), ...(input.model ? { model: input.model } : {}) });
    return { verdict: applyVideoFaults(verdict, reply.faults, model), path: "video" };
  } catch (err) {
    if (err instanceof UnsupportedInputError) return frames(err.message);
    const msg = String((err as Error)?.message ?? err);
    if ((err as Error)?.name !== "QuotaExceededError" && (err as Error)?.name !== "LlmOutputError" && REFUSED.test(msg)) return frames(`provider refused the video: ${msg.slice(0, 160)}`);
    throw err;
  }
}
