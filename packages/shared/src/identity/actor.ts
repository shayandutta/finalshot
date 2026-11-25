/**
 * WORKFLOWS_PLAN §4g (Phase 6c): "face 100%" is not something any generator guarantees; we get close by STACKING:
 * strong references (5-10 photos per actor, tagged by angle and expression), a strict identity gate per keyframe (the
 * face_check judge + a face-similarity score against the reference set), a consented face-refine pass, and refusing
 * frames that drift. Clothes are never part of identity (a costume per world is fine). Product copy: "your face,
 * checked in every frame", never "100% guaranteed". All pure.
 */
import { z } from "zod";

export const ACTOR_ANGLES = ["front", "three_quarter_left", "three_quarter_right", "profile_left", "profile_right"] as const;
export type ActorAngle = (typeof ACTOR_ANGLES)[number];
export const ACTOR_EXPRESSIONS = ["neutral", "smiling", "talking"] as const;
export type ActorExpression = (typeof ACTOR_EXPRESSIONS)[number];

/** One extra reference photo of an actor (the item's main photo is its front reference). */
export const ActorPhotoSchema = z.object({
  assetId: z.string().min(1).max(40),
  angle: z.enum(ACTOR_ANGLES),
  expression: z.enum(ACTOR_EXPRESSIONS).default("neutral"),
});
export type ActorPhoto = z.infer<typeof ActorPhotoSchema>;
/**
 * 5-10 photos is the target for references (§4g-1); a trained face model wants 10-20 (FACE_MIN_PHOTOS..FACE_MAX_PHOTOS,
 * 2026-11-26), so an actor holds the main photo + up to 19 more.
 */
export const MAX_ACTOR_PHOTOS = 19;
export const ActorPhotosSchema = z.array(ActorPhotoSchema).max(MAX_ACTOR_PHOTOS);
export const ActorPhotoBody = ActorPhotoSchema.extend({ consent: z.boolean().optional() });

/**
 * A face-similarity score of one frame against the actor's reference set (an embedding model or a vendor API, behind
 * IdentityScoreProvider). LICENCE: InsightFace / ArcFace pretrained weights are NON-commercial; only a commercial-OK
 * model or vendor may be wired (Shayan's yes after reading the licence text, §8 decision 7).
 */
export interface IdentityScore { faceFound: boolean; similarity: number; faceBox?: { x: number; y: number; w: number; h: number } }

/** NOT MEASURED: a placeholder until Phase 7 tunes it on Shayan's own photos (cosine similarity, 0..1). */
export const IDENTITY_THRESHOLD = 0.6;
/** Redraws before the face-refine pass (§4g-2). */
export const IDENTITY_MAX_REDRAWS = 2;

export type IdentityDecision = { verdict: "pass" } | { verdict: "redraw"; reason: string } | { verdict: "refine"; reason: string } | { verdict: "no_face"; reason: string };

/** What the gate does with a score: pass; redraw (up to 2); then the consented face-refine pass; a missing face is its own case. */
export function identityDecision(score: IdentityScore, attempt: number, opts: { threshold?: number; refineConsented?: boolean } = {}): IdentityDecision {
  const t = opts.threshold ?? IDENTITY_THRESHOLD;
  if (!score.faceFound) return { verdict: "no_face", reason: "no face found where the hero should be" };
  if (score.similarity >= t) return { verdict: "pass" };
  const why = `face similarity ${score.similarity.toFixed(2)} below ${t.toFixed(2)}`;
  if (attempt < IDENTITY_MAX_REDRAWS) return { verdict: "redraw", reason: why };
  return opts.refineConsented ? { verdict: "refine", reason: `${why} after ${IDENTITY_MAX_REDRAWS} redraws: face-refine from the actor's own photos` } : { verdict: "redraw", reason: `${why}; face-refine is off (no consent for it): last redraw` };
}
