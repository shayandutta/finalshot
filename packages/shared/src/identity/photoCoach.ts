/**
 * WORKFLOWS_PLAN §4i (Phase 6e): photo coaching when the face may drift. Before any paid step a FREE check rates the
 * actor's photos against what the plan needs and tells the user exactly what to add, in plain words: "Your face will look
 * more like you with 3 more photos: ✓ front ✗ left side ...". We warn, we don't block, except below 2 photos.
 * v1 uses what is free: the photo count, the angle + expression tags the user ticks in the Library, and (when known) the
 * photo's face size / blur / filter flags. Later (paid, Phase 7): the identity score of the first keyframe. Pure.
 */
import type { ActorAngle, ActorExpression } from "./actor";

export interface CoachPhoto {
  angle: ActorAngle;
  expression: ActorExpression;
  /** optional quality flags, when measured (face height in px, blur, filters, sunglasses/hat, a group photo, harsh shadow) */
  faceHeightPx?: number;
  blurry?: boolean;
  filtered?: boolean;
  covered?: boolean;
  group?: boolean;
  harshShadow?: boolean;
}

export const COACH_TARGET_PHOTOS = 5;
export const COACH_BLOCK_BELOW = 2;
export const MIN_FACE_PX = 300;

const LABEL: Record<string, string> = { front: "front", three_quarter: "a three-quarter view", three_quarter_left: "three-quarter left", three_quarter_right: "three-quarter right", profile_left: "left side", profile_right: "right side", smiling: "smiling", talking: "talking" };

export interface CoachNeeds { angles: Set<string>; talking: boolean }

/** What the plan needs of this person: the angles its medium/close shots show them from, and whether they talk. */
export function needsFromShots(shots: { facing: string; size: string; talking?: boolean }[]): CoachNeeds {
  const angles = new Set<string>(["front"]);
  let talking = false;
  for (const s of shots) {
    if (s.talking) talking = true;
    if (!["medium", "close", "extreme_close", "medium_wide"].includes(s.size)) continue;
    if (s.facing === "left") angles.add("profile_left");
    else if (s.facing === "right") angles.add("profile_right");
    else if (s.facing === "three_quarter") angles.add("three_quarter");
  }
  return { angles, talking };
}

export interface CoachResult {
  level: "ok" | "warn" | "block";
  /** one line per item: "✓ front", "✗ left side" */
  checklist: { label: string; ok: boolean }[];
  /** the friendly headline, plain words */
  message: string;
  tips: string[];
  missing: string[];
}

export function photoCoach(photos: CoachPhoto[], needs: CoachNeeds = { angles: new Set(["front", "three_quarter", "profile_left"]), talking: true }): CoachResult {
  const have = new Set(photos.map((p) => p.angle));
  const hasAngle = (a: string) => a === "three_quarter" ? have.has("three_quarter_left") || have.has("three_quarter_right") : have.has(a as ActorAngle);
  const want = [...needs.angles];
  // a profile or three-quarter angle is always worth having, even when the plan shows only the front
  if (!want.some((a) => a !== "front")) want.push("three_quarter");
  const checklist = want.map((a) => ({ label: LABEL[a] ?? a, ok: hasAngle(a) }));
  checklist.push({ label: "smiling", ok: photos.some((p) => p.expression === "smiling") });
  if (needs.talking) checklist.push({ label: "talking", ok: photos.some((p) => p.expression === "talking") });
  const tips: string[] = [];
  const bad = (f: (p: CoachPhoto) => boolean) => photos.some(f);
  if (bad((p) => p.faceHeightPx !== undefined && p.faceHeightPx < MIN_FACE_PX)) tips.push("Use photos where your face fills most of the picture.");
  if (bad((p) => !!p.blurry)) tips.push("Some photos are blurry: use sharp ones.");
  if (bad((p) => !!p.filtered)) tips.push("Skip filtered or beauty-mode photos.");
  if (bad((p) => !!p.covered)) tips.push("No sunglasses or hats covering your face.");
  if (bad((p) => !!p.group)) tips.push("Use photos of just you, not group photos.");
  if (bad((p) => !!p.harshShadow)) tips.push("Soft, even light works best (daylight by a window).");
  if (!tips.length) tips.push("Tip: daylight, no sunglasses, face filling most of the photo.");
  const missing = checklist.filter((c) => !c.ok).map((c) => c.label);
  const more = Math.max(COACH_TARGET_PHOTOS - photos.length, missing.length);
  if (photos.length < COACH_BLOCK_BELOW) return { level: "block", checklist, missing, tips, message: `Add at least ${COACH_BLOCK_BELOW} photos of yourself first (${COACH_TARGET_PHOTOS} or more is best).` };
  if (more <= 0 && tips.length === 1 && tips[0]!.startsWith("Tip:")) return { level: "ok", checklist, missing, tips, message: "Your photos look good." };
  return { level: "warn", checklist, missing, tips, message: `Your face will look more like you with ${Math.max(1, more)} more photo${Math.max(1, more) === 1 ? "" : "s"}.` };
}

/** The angle a drifting shot needs, from its facing (pause-and-ask during the run). */
export function angleForFacing(facing: string): ActorAngle | "three_quarter" {
  return facing === "left" ? "profile_left" : facing === "right" ? "profile_right" : facing === "three_quarter" ? "three_quarter" : "front";
}

/** "Shot 4 needs your left side: add one photo and we'll redo it." (plain words, one action) */
export function driftCoaching(shotLabel: string, facing: string, photos: Pick<CoachPhoto, "angle">[]): { message: string; angle: string; alreadyHave: boolean } {
  const a = angleForFacing(facing);
  const have = a === "three_quarter" ? photos.some((p) => p.angle === "three_quarter_left" || p.angle === "three_quarter_right") : photos.some((p) => p.angle === a);
  const name = LABEL[a] ?? a;
  return have
    ? { angle: a, alreadyHave: true, message: `${shotLabel} doesn't look enough like you yet. Add another clear photo of your ${name} and we'll redo it.` }
    : { angle: a, alreadyHave: false, message: `${shotLabel} needs your ${name}: add one photo and we'll redo it.` };
}
