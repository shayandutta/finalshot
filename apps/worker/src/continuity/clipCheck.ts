import { asksForCameraLook, type ShotVerdict } from "@frameloop/shared";
import { JUDGE_FRAMES, type JudgeInput } from "./judge";

/** Where a clip is sampled for its check (fractions of its length). */
export const CLIP_FRAMES = JUDGE_FRAMES;

/** What a clip's judge call needs from the graph: its frames, its keyframe's plan, the references, other shots. */
export interface ClipJudgeContext {
  frames: Buffer[];
  keyframe: { params: { action?: string; firstFrame?: string; people?: number } };
  /** the keyframe's character_sheet parents: people and subjects (animals, objects) */
  sheets: { params: { description?: string; kind?: string }; image: Buffer }[];
  location?: { params: { description?: string }; image: Buffer };
  otherShots: Buffer[];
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
    ...(c.projectId ? { projectId: c.projectId } : {}),
    ...(c.model ? { model: c.model } : {}),
  };
}

/** A clip fails its check when the verdict is red (a hard problem). */
export function clipFailed(v: Pick<ShotVerdict, "score">): boolean {
  return v.score === "red";
}
