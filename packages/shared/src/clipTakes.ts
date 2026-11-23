import { z } from "zod";

/**
 * "Retake clip" (storyboard, after the film exists): a new take of ONE shot's video. The approved keyframe stays;
 * the take gets a new seed and an optional note appended to the Wan prompt. Every take is a succeeded generation job
 * of the shot_video node (its outputKey is kept per job), so old and new sit side by side; the user picks one and
 * the film re-assembles + re-finishes with it (no other clip re-renders). Pure helpers, shared by API, worker, web.
 */

export const RETAKE_NOTE_MAX = 300;
export const RetakeBody = z.object({ note: z.string().trim().max(RETAKE_NOTE_MAX).optional() });

/** The Wan prompt with the user's retake note appended (one sentence; nothing when there is no note). */
export function withRetakeNote(prompt: string, note?: unknown): string {
  const n = typeof note === "string" ? note.trim().replace(/\s+/g, " ").slice(0, RETAKE_NOTE_MAX).replace(/[.\s]+$/, "") : "";
  return n ? `${prompt.trim()} ${n}.` : prompt;
}

export interface ClipTake {
  jobId: string;
  seed: number | null;
  note: string | null;
  /** the take the shot (and so the film) uses now */
  current: boolean;
  finishedAt: string | null;
  outputUrl?: string | null;
}

interface TakeJob { id: string; status: string; outputKey: string | null; request: unknown; finishedAt: Date | string | null }

/** Every finished take of a shot video, newest first; the one whose output the node holds is `current`. */
export function clipTakes(node: { outputKey: string | null }, jobs: readonly TakeJob[], max = 4): ClipTake[] {
  return jobs
    .filter((j) => j.status === "succeeded" && j.outputKey)
    .sort((a, b) => new Date(b.finishedAt ?? 0).getTime() - new Date(a.finishedAt ?? 0).getTime())
    .slice(0, max)
    .map((j) => {
      const r = (j.request ?? {}) as { seed?: unknown; retakeNote?: unknown };
      return {
        jobId: j.id,
        seed: typeof r.seed === "number" ? r.seed : null,
        note: typeof r.retakeNote === "string" && r.retakeNote ? r.retakeNote : null,
        current: j.outputKey === node.outputKey,
        finishedAt: j.finishedAt == null ? null : new Date(j.finishedAt).toISOString(),
      };
    });
}

/**
 * Why a clip can't be retaken now (null = it can). Only after the film exists; never while the shot is in flight;
 * never for a clip the next shot continues from (its keyframe is that clip's last frame: a new take would make the
 * next shot stale too, and "no other clip re-renders" would not hold).
 */
export function retakeBlockReason(a: { videoType: string; videoStatus: string; hasOutput: boolean; filmExists: boolean; inFlight: boolean; feedsKeyframe: boolean }): string | null {
  if (a.videoType !== "shot_video") return "only shot videos can be retaken";
  if (!a.filmExists) return "retake a clip once the film is made";
  if (a.inFlight) return "this shot is still being made";
  if (!a.hasOutput) return "this shot has no clip yet";
  if (a.feedsKeyframe) return "the next shot continues from this clip's last frame, so it can't be retaken alone";
  return null;
}
