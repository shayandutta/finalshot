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
/**
 * Leftovers L2 (gap #14): an actor may also hold ONE short consented video of only them (3-8 s: Kling's own element
 * video length; fal takes 3-10.05 s), used as the Kling video element (one per request). Stored in the same Json column
 * as the photos (LibraryItem.photos, no migration) as an entry of its own shape, `kind: "video"`; ActorPhotosSchema
 * drops it, so every photo reader keeps seeing photos only. Writers keep it with withActorVideo.
 */
export const ACTOR_VIDEO_SEC = { min: 3, max: 8 } as const;
export const ActorVideoSchema = z.object({
  kind: z.literal("video"),
  assetId: z.string().min(1).max(40),
  durationSec: z.number().min(ACTOR_VIDEO_SEC.min).max(ACTOR_VIDEO_SEC.max + 0.05),
  /** the user confirmed only this person is in the video (a video element is one person) */
  singlePerson: z.literal(true),
});
export type ActorVideo = z.infer<typeof ActorVideoSchema>;
const isVideoEntry = (x: unknown) => !!x && typeof x === "object" && (x as { kind?: unknown }).kind === "video";
export const ActorPhotosSchema = z.preprocess((v) => (Array.isArray(v) ? v.filter((x) => !isVideoEntry(x)) : v), z.array(ActorPhotoSchema).max(MAX_ACTOR_PHOTOS));
export const ActorVideoBody = z.object({ assetId: z.string().min(1).max(40), consent: z.boolean().optional(), singlePerson: z.literal(true) });
/** The actor's video element entry, if any (the first valid one). Pure. */
export function actorVideoOf(photos: unknown): ActorVideo | undefined {
  if (!Array.isArray(photos)) return undefined;
  for (const x of photos) { if (!isVideoEntry(x)) continue; const p = ActorVideoSchema.safeParse(x); if (p.success) return p.data; }
  return undefined;
}
/** The Json to store: the photos as given + the actor's video (`null` removes it; `undefined` keeps the one stored in `stored`). Pure. */
export function withActorVideo(photos: ActorPhoto[], stored: unknown, video?: ActorVideo | null): (ActorPhoto | ActorVideo)[] {
  const v = video === undefined ? actorVideoOf(stored) : video ?? undefined;
  return [...photos, ...(v ? [v] : [])];
}
/** Adding a photo: angle and expression are optional tags (untagged = front, neutral); several photos can be added at once. */
export const ActorPhotoBody = ActorPhotoSchema.extend({ angle: z.enum(ACTOR_ANGLES).default("front"), consent: z.boolean().optional() });

/**
 * A face-similarity score of one frame against the actor's reference set (an embedding model or a vendor API, behind
 * IdentityScoreProvider). LICENCE: InsightFace / ArcFace pretrained weights are NON-commercial; only a commercial-OK
 * model or vendor may be wired (the owner's yes after reading the licence text, §8 decision 7).
 */
export interface IdentityScore { faceFound: boolean; similarity: number; faceBox?: { x: number; y: number; w: number; h: number } }

/** NOT MEASURED: a placeholder until Phase 7 tunes it on the owner's own photos (cosine similarity, 0..1). */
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
