import { asksForCameraLook, clipPlanFor, identityLockFor, lifeBackground, type Life, type ShotVerdict } from "@frameloop/shared";
import type { JudgeInput } from "./judge";

/**
 * Where a clip is sampled for its check (fractions of its length): start, 25%, 50%, 75%, end (Desert Sunset item 4).
 * Before: 4 frames at 2/33/66/98% with no per-body check, so a head that changed kind between them, or a figure
 * that split in two, passed. The end frame is taken just before the clip's last instant (frameTimes).
 */
export const CLIP_FRAMES = [0, 0.25, 0.5, 0.75, 1];

/** What a clip's judge call needs from the graph: its frames, its keyframe's plan, the references, other shots. */
export interface ClipJudgeContext {
  frames: Buffer[];
  keyframe: { params: { action?: string; firstFrame?: string; people?: number; spec?: { crowd?: string; surreal?: unknown[] } } };
  /** the keyframe's character_sheet parents: people and subjects (animals, objects) */
  sheets: { params: { description?: string; kind?: string }; image: Buffer }[];
  location?: { params: { description?: string; crowd?: boolean; life?: Life; extras?: string[] }; image: Buffer };
  otherShots: Buffer[];
  /** where the frames were taken (default CLIP_FRAMES) */
  fractions?: number[];
  projectId?: string;
  model?: string;
}

/**
 * Pure: the judge input for one clip (the continuity processor and the LIVE clip suite both use it, so the
 * suite asks exactly what the product asks).
 */
export function clipJudgeInput(c: ClipJudgeContext): JudgeInput {
  const p = c.keyframe.params;
  return {
    frames: c.frames,
    sheets: c.sheets.map((s) => s.image),
    location: c.location?.image,
    characters: c.sheets.map((s) => s.params.description ?? ""),
    locationText: c.location ? c.location.params.description : undefined,
    action: p.action ?? "",
    otherShots: c.otherShots,
    // the clip is judged on gaze too (Ridge at Dawn s3: the keyframe looked away, the clip grinned into the lens)
    ...(c.sheets.length && !asksForCameraLook(`${p.firstFrame ?? ""} ${p.action ?? ""}`) ? { gaze: "nobody looks into the camera" } : {}),
    // item 4: the bodies over time, per planned person and animal (the keyframe's references + its planned people)
    // A2: a place with everyday life: passers-by (and its birds) come and go through the clip
    clip: { ...clipPlanFor(c.sheets.map((s) => s.params), typeof p.people === "number" ? p.people : undefined, c.frames.length, lifeBackground(c.location?.params.life?.items?.length ? c.location.params.life : undefined, c.location?.params.crowd || !!p.spec?.crowd || !!c.location?.params.extras?.length)), ...(p.spec?.surreal?.length ? { surreal: p.spec.surreal.length } : {}), fractions: c.fractions ?? CLIP_FRAMES },
    // B3 identity lock: the clip's main person stays the character sheet's person in every frame (a different person = retake)
    ...(identityLockFor(c.sheets).length ? { identityLock: identityLockFor(c.sheets) } : {}),
    ...(c.projectId ? { projectId: c.projectId } : {}),
    ...(c.model ? { model: c.model } : {}),
  };
}

/** A clip fails its check when the verdict is red (a hard problem). */
export function clipFailed(v: Pick<ShotVerdict, "score">): boolean {
  return v.score === "red";
}
