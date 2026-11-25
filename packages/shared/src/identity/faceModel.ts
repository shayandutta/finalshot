/**
 * Trained face model (Shayan 2026-11-26): the rules around the LoRA face-refine pass, pure. The provider calls live in
 * packages/providers/src/fal/face.ts, the worker flow in apps/worker/src/generation/faceModel.ts.
 *
 * Flow per person keyframe (FACE_MODEL=1 and the person's actor has a ready face model):
 *   score the Gemini keyframe -> already a clear match (>= FACE_SKIP_REFINE): keep it, no refine spend
 *   -> else repaint the face with the LoRA -> score -> below FACE_MATCH_THRESHOLD: ONE more refine (new seed)
 *   -> keep the best-scoring frame (the original included) -> still below: flagged (never a failed shot).
 * Product copy: "your face, checked in every frame", never "100%".
 */

/** TUNING (NOT MEASURED): the judge's similarity a frame needs to pass. Calibrate on Shayan's own photos. */
export const FACE_MATCH_THRESHOLD = 0.75;
/** TUNING (NOT MEASURED): a Gemini keyframe this sure is kept as it is (saves a refine). */
export const FACE_SKIP_REFINE = 0.92;
/** Refine passes per keyframe: the first + ONE redraw. */
export const FACE_REFINE_MAX_PASSES = 2;
/** NOT MEASURED: a Gemini flash judge call with 1 frame + up to 4 reference photos (~$0.003-0.005, other judges' ledger). */
export const FACE_MATCH_CALL_USD = 0.005;
/** Reference photos sent to the judge (the clearest front ones first). */
export const FACE_MATCH_MAX_REFS = 4;

export const faceModelOn = (env: Record<string, string | undefined>) => env.FACE_MODEL === "1";

export interface FaceScore { faceFound: boolean; similarity: number; faceBox?: { x: number; y: number; w: number; h: number }; reason?: string }

export type FaceStep = { action: "keep"; why: string } | { action: "refine"; why: string } | { action: "skip"; why: string };

/** What to do after scoring the ORIGINAL keyframe. */
export function firstFaceStep(s: FaceScore): FaceStep {
  if (!s.faceFound || !s.faceBox) return { action: "skip", why: "no face to refine (seen from behind or hidden)" };
  if (s.similarity >= FACE_SKIP_REFINE) return { action: "keep", why: `already a clear match (${s.similarity.toFixed(2)})` };
  return { action: "refine", why: `similarity ${s.similarity.toFixed(2)}: repaint the face with the face model` };
}

/** After a refine pass `pass` (1-based) scored `s`: another pass, or stop. */
export function afterRefine(s: FaceScore, pass: number): "pass" | "again" | "stop" {
  if (s.faceFound && s.similarity >= FACE_MATCH_THRESHOLD) return "pass";
  return pass < FACE_REFINE_MAX_PASSES ? "again" : "stop";
}

/** The best of the candidates (the original first, so a tie keeps the untouched frame). */
export function bestFace<T extends { score: FaceScore }>(candidates: T[]): T {
  return candidates.reduce((a, b) => ((b.score.faceFound ? b.score.similarity : -1) > (a.score.faceFound ? a.score.similarity : -1) ? b : a));
}

/** Estimate per person keyframe with a face model: 1.5 refine passes (NOT MEASURED) + their judge calls. */
export function faceRefineEstimateUsd(refineUsd: number): number {
  const passes = 1.5;
  return Math.round((passes * refineUsd + (1 + passes) * FACE_MATCH_CALL_USD) * 10_000) / 10_000;
}
