import { z } from "zod";
import { asksForCameraLook } from "./continuity";
import { eyeLineFor } from "./realism";
import type { Shot, ShotList } from "./shotList";

/**
 * Part B: Shot Spec v2 (Shayan 2026-11-22). Every shot carries explicit, typed fields, and the keyframe and Wan
 * prompts are COMPILED from them by code (compilePrompt.ts). Every field is optional on a plan: resolveSpec fills
 * the missing ones from what older plans already have (camera, angle, facing, cameraMove, direction, firstFrame),
 * so old plans load and compile the same way. In Script mode the script's own words win (resolveSpec reads them).
 */
export const SHOT_SIZES = ["extreme_wide", "wide", "medium_wide", "medium", "close", "extreme_close"] as const;
export type ShotSize = (typeof SHOT_SIZES)[number];
export const THIRDS = ["left", "centre", "right"] as const;
export type Third = (typeof THIRDS)[number];
/** Which way the main subject faces in the frame: toward the camera, away, screen-left, screen-right, three-quarter. */
export const SPEC_FACINGS = ["toward", "away", "left", "right", "three_quarter"] as const;
export type SpecFacing = (typeof SPEC_FACINGS)[number];
export const HEADROOMS = ["tight", "normal", "generous"] as const;
export const CAMERA_HEIGHTS = ["ground", "knee", "waist", "eye", "high", "overhead"] as const;
/** Camera-move presets; WAN_MOVE is the wording Wan gets for each one. */
export const CAMERA_PRESETS = ["static", "push_in", "pull_out", "pan_left", "pan_right", "tilt_up", "tilt_down", "tracking", "orbit", "handheld", "crane_up", "drone"] as const;
export type CameraPreset = (typeof CAMERA_PRESETS)[number];
export const PLAN_STYLES = ["default", "calm_wide"] as const;
export type PlanStyle = (typeof PLAN_STYLES)[number];

/** The mapping table: preset -> Wan-friendly wording (plain, physical, one move, positive phrasing). */
export const WAN_MOVE: Record<CameraPreset, string> = {
  static: "Static locked-off camera on a tripod, the frame does not move",
  push_in: "The camera pushes in slowly and steadily toward the subject",
  pull_out: "The camera pulls back slowly and steadily, revealing more of the place",
  pan_left: "The camera pans slowly to the left",
  pan_right: "The camera pans slowly to the right",
  tilt_up: "The camera tilts slowly upward",
  tilt_down: "The camera tilts slowly downward",
  tracking: "The camera tracks smoothly alongside the subject at the same pace",
  orbit: "The camera orbits slowly around the subject",
  handheld: "Handheld camera with a slight natural sway",
  crane_up: "The camera rises slowly on a crane",
  drone: "Aerial drone shot, flying slowly and steadily",
};

export const SIZE_WORDS: Record<ShotSize, string> = {
  extreme_wide: "an extreme wide shot", wide: "a wide shot", medium_wide: "a medium-wide shot (head to knees)",
  medium: "a medium shot (head to waist)", close: "a close-up (head and shoulders)", extreme_close: "an extreme close-up",
};
const LENS_FOR: Record<ShotSize, number> = { extreme_wide: 24, wide: 35, medium_wide: 35, medium: 50, close: 85, extreme_close: 100 };

/** What a plan may say per shot (all optional; the planner writes them, resolveSpec fills the rest). */
export const ShotSpecSchema = z.object({
  size: z.enum(SHOT_SIZES).optional(),
  cameraHeight: z.enum(CAMERA_HEIGHTS).optional(),
  lensMm: z.number().int().min(12).max(200).optional(),
  third: z.enum(THIRDS).optional(), // where the main subject sits: left third, centre, right third
  facing: z.enum(SPEC_FACINGS).optional(),
  headroom: z.enum(HEADROOMS).optional(),
  move: z.enum(CAMERA_PRESETS).optional(),
  time: z.string().max(80).optional(), // time of day; default: the place's light line
  lightChange: z.string().max(200).optional(), // how the light differs from the previous shot / moves during this one
  actionStart: z.string().max(400).optional(), // the state at the first instant (default firstFrame)
  actionEnd: z.string().max(400).optional(), // the state at the last instant (default endState)
  eyeLine: z.string().max(200).optional(), // what the person looks at (named), never the camera unless asked
  mood: z.string().max(120).optional(),
  negatives: z.array(z.string().min(1).max(80)).max(8).optional(), // what must not appear
});
export type ShotSpecInput = z.infer<typeof ShotSpecSchema>;

/** A continuity anchor (supervisor, 2026-11-22): a character's wardrobe or a key object, compiled into every prompt it applies to. */
export const AnchorSchema = z.object({
  text: z.string().min(1).max(200),
  characterId: z.string().max(40).optional(), // only shots with this person (none = every shot)
  subjectId: z.string().max(40).optional(), // only shots with this subject
});

/** The resolved spec: every field set. Stored on node params (spec) so the worker compiles from it. */
export const ResolvedSpecSchema = z.object({
  v: z.literal(2),
  shotId: z.string(),
  style: z.enum(PLAN_STYLES),
  place: z.object({ id: z.string(), name: z.string(), description: z.string(), interior: z.boolean().optional(), crowd: z.boolean().optional() }).nullable(),
  time: z.string().optional(),
  light: z.string().optional(),
  lightChange: z.string().optional(),
  wardrobe: z.array(z.object({ characterId: z.string(), name: z.string(), outfit: z.string(), look: z.string() })),
  subjects: z.array(z.object({ id: z.string(), name: z.string(), description: z.string() })),
  anchors: z.array(z.string()),
  size: z.enum(SHOT_SIZES),
  angle: z.enum(["eye_level", "low", "high", "overhead"]),
  cameraHeight: z.enum(CAMERA_HEIGHTS),
  lensMm: z.number().int(),
  third: z.enum(THIRDS),
  facing: z.enum(SPEC_FACINGS),
  headroom: z.enum(HEADROOMS),
  move: z.enum(CAMERA_PRESETS),
  moveText: z.string().optional(), // the user's own camera words: they win over the preset wording
  framingText: z.string().optional(),
  actionStart: z.string(),
  action: z.string(),
  actionEnd: z.string().optional(),
  eyeLine: z.string().optional(),
  cameraLook: z.boolean(), // the shot asks for a look into the lens
  mood: z.string().optional(),
  emotion: z.string().optional(),
  negatives: z.array(z.string()),
  scriptText: z.string().optional(),
  people: z.number().int(),
  // where each field came from: "plan" (written by the planner), "script" (the user's script), "derived" (code default)
  sources: z.record(z.string(), z.enum(["plan", "script", "derived"])),
});
export type ResolvedSpec = z.infer<typeof ResolvedSpecSchema>;

const CAMERA_TO_SIZE: Record<string, ShotSize> = { wide: "wide", medium: "medium", close: "close", over_shoulder: "medium" };
const NEAR: ShotSize[] = ["medium", "close", "extreme_close"];
export const isNear = (s: ShotSize) => NEAR.includes(s);
export const isWideSize = (s: ShotSize) => s === "wide" || s === "extreme_wide" || s === "medium_wide";

/** The earliest match in text from a table (the first thing the text says wins). */
function first<T>(text: string, table: [RegExp, T][]): T | undefined {
  let best: { at: number; v: T } | undefined;
  for (const [re, v] of table) { const m = re.exec(text); if (m && (!best || m.index < best.at)) best = { at: m.index, v }; }
  return best?.v;
}
/** Sizes the user's words name, finest first ("extreme close-up" before "close-up"). */
export function sizeIn(text: string): ShotSize | undefined {
  return first<ShotSize>(text, [
    [/\bextreme[- ]close[- ]?ups?\b|\bECU\b|\bmacro\b/i, "extreme_close"],
    [/\bextreme[- ]wide\b|\bextreme long shot\b|\btiny in the frame\b/i, "extreme_wide"],
    [/\bmedium[- ]wide\b|\bfull[- ]shot\b|\bfull[- ]length\b|\bcowboy shot\b/i, "medium_wide"],
    [/\b(?<!extreme[- ])close[- ]?ups?\b|\bclose shot\b|\bclose on\b/i, "close"],
    [/\bmedium(?![- ]wide)(?:[- ](?:close|side|front|back|long))?[- ](?:shot|view|frame)\b|\bmid[- ]shot\b/i, "medium"],
    [/\b(?<!extreme[- ])wide[- ](?:shot|view|angle|frame)\b|\blong shot\b|\bestablishing shot\b|\bsmall in the frame\b/i, "wide"],
  ]);
}
/** The third of the frame the words put the subject in. */
export function thirdIn(text: string): Third | undefined {
  return first<Third>(text, [
    [/\bleft third\b|\b(?:on|in|at) the left (?:of|side of) (?:the )?frame\b|\bframe[- ]left\b|\bscreen[- ]left\b/i, "left"],
    [/\bright third\b|\b(?:on|in|at) the right (?:of|side of) (?:the )?frame\b|\bframe[- ]right\b|\bscreen[- ]right\b/i, "right"],
    [/\b(?:in the )?cent(?:re|er)(?: of the frame| frame)?\b/i, "centre"],
  ]);
}
/** The facing the words give: seen from behind, in profile toward the left/right, three-quarter, to camera. */
export function facingIn(text: string): SpecFacing | undefined {
  const side = /\b(?:in profile|profile|from the side|side(?:-on)? view|side profile)\b/i.test(text);
  const dir = /\b(?:turns?|looks?|faces?|facing|toward|towards|to)\s+(?:her |his |their )?(?:head\s+)?(?:toward |towards |to )?the (left|right)\b/i.exec(text);
  return first<SpecFacing>(text, [
    [/\b(?:seen )?from behind\b|\bback to (?:the )?camera\b|\bfacing away\b|\brear view\b|\bback view\b/i, "away"],
    [/\bthree-quarter view\b|\bthree-quarters? (?:profile|angle)\b/i, "three_quarter"],
    [/\b(?:in profile|profile|from the side|side(?:-on)? view|side profile)\b/i, side && dir ? (dir[1]!.toLowerCase() as "left" | "right") : "three_quarter"],
    [/\b(?:faces|facing|looks? (?:into|at)) (?:the )?(?:camera|lens)\b/i, "toward"],
  ]);
}

const HEIGHT_FOR: Record<string, (typeof CAMERA_HEIGHTS)[number]> = { eye_level: "eye", low: "knee", high: "high", overhead: "overhead" };

/** An older plan's cameraMove (+ its screen direction) as a preset. */
export function presetFor(move: string | undefined, direction?: string | null): CameraPreset {
  switch (move) {
    case "dolly_in": return "push_in";
    case "dolly_out": return "pull_out";
    case "pan": return direction === "rtl" ? "pan_left" : "pan_right";
    case "tilt": return "tilt_up";
    case "truck": case "tracking": return "tracking";
    case "orbit": case "helical": return "orbit";
    case "handheld": return "handheld";
    case "crane": case "pedestal": return "crane_up";
    case "drone": return "drone";
    default: return "static";
  }
}

const TIME_OF_DAY = /\b(blue dusk|dawn|sunrise|morning|midday|noon|afternoon|golden hour|sunset|dusk|twilight|evening|night|midnight|blue hour)\b/i;

type PlanLike = Partial<Pick<ShotList, "characters" | "subjects" | "locations" | "anchors" | "style">> & Pick<ShotList, "shots">;

/**
 * Every field of a shot's spec, set: the planner's value, else the script's words (Script mode: the script wins over
 * the planner), else a default from the older fields. Deterministic: same plan, same spec.
 */
export function resolveSpec(list: PlanLike, shot: Shot): ResolvedSpec {
  const s: ShotSpecInput = shot.spec ?? {};
  const src: Record<string, "plan" | "script" | "derived"> = {};
  const pick = <T>(field: string, script: T | undefined, plan: T | undefined, derived: T): T => {
    if (script !== undefined) { src[field] = "script"; return script; }
    if (plan !== undefined) { src[field] = "plan"; return plan; }
    src[field] = "derived"; return derived;
  };
  const script = shot.scriptText ?? "";
  const ordered = [...list.shots].sort((a, b) => a.order - b.order);
  const loc = (list.locations ?? []).find((l) => l.id === shot.locationId);
  const people = shot.characterIds.length;
  const text = `${shot.firstFrame} ${shot.action} ${shot.framingText ?? ""}`;
  const cameraLook = asksForCameraLook(`${script} ${text}`);

  const size = pick("size", script ? sizeIn(script) : undefined, s.size, sizeIn(shot.framingText ?? "") ?? CAMERA_TO_SIZE[shot.camera] ?? "medium");
  const derivedFacing: SpecFacing = shot.facing === "camera" ? "toward" : shot.facing === "away" ? "away"
    : facingIn(shot.firstFrame) ?? (shot.direction === "ltr" ? "right" : shot.direction === "rtl" ? "left" : "three_quarter");
  let facing = pick("facing", script ? facingIn(script) : undefined, s.facing, derivedFacing);
  // the eye-line rule (moved here from the keyframe prompt, Ridge at Dawn s3): a person in a medium or close shot
  // turns three-quarter or profile unless the shot asks for a look into the lens
  if (people > 0 && isNear(size) && facing === "toward" && !cameraLook) { facing = "three_quarter"; src.facing = "derived"; }
  const third = pick("third", script ? thirdIn(script) : undefined, s.third, thirdIn(shot.firstFrame) ?? "centre");
  const eyeTarget = people > 0 && !cameraLook ? (eyeLineFor(shot.firstFrame, shot.action) ?? "the action in front of them") : undefined;
  const eyeLine = people > 0 && !cameraLook ? pick("eyeLine", undefined, s.eyeLine, eyeTarget) : undefined;

  // light: the place's own light line; lightChange only when the plan says so (per shot, else per place after its first shot)
  const firstHere = ordered.find((x) => x.locationId === shot.locationId)?.id === shot.id;
  const lightChange = s.lightChange ?? (!firstHere ? loc?.lightChange : undefined);
  if (lightChange) src.lightChange = s.lightChange ? "plan" : "derived";
  const time = s.time ?? (script ? TIME_OF_DAY.exec(script)?.[0]?.toLowerCase() : undefined) ?? (loc?.light ? TIME_OF_DAY.exec(loc.light)?.[0]?.toLowerCase() : undefined);
  if (time) src.time = s.time ? "plan" : "derived";
  src.actionStart = s.actionStart ? "plan" : "derived"; // an edited FIRST INSTANT wins over the node's old first frame

  const chars = (list.characters ?? []).filter((c) => shot.characterIds.includes(c.id));
  const subjects = (list.subjects ?? []).filter((x) => shot.subjectIds.includes(x.id));
  const anchors = (list.anchors ?? [])
    .filter((a) => (!a.characterId || shot.characterIds.includes(a.characterId)) && (!a.subjectId || shot.subjectIds.includes(a.subjectId)))
    .map((a) => a.text);
  // derived negatives: an empty place stays empty (Desert Sunset sh6: the keyframe added a camel)
  const negatives = [...(s.negatives ?? []), ...(people === 0 && subjects.length === 0 ? ["people", "animals"] : [])];

  return {
    v: 2,
    shotId: shot.id,
    style: list.style ?? "default",
    place: loc ? { id: loc.id, name: loc.name, description: loc.description, ...(loc.interior !== undefined ? { interior: loc.interior } : {}), ...(loc.crowd ? { crowd: true } : {}) } : null,
    ...(time ? { time } : {}),
    ...(loc?.light ? { light: loc.light } : {}),
    ...(lightChange ? { lightChange } : {}),
    wardrobe: chars.map((c) => ({ characterId: c.id, name: c.name, outfit: [c.appearance.outfit, c.appearance.footwear, ...(c.appearance.accessories ?? [])].join("; "), look: `${c.name}: ${c.description} Face: ${c.appearance.face}. Hair: ${c.appearance.hair}. Build: ${c.appearance.build}.` })),
    subjects: subjects.map((x) => ({ id: x.id, name: x.name, description: x.description })),
    anchors,
    size,
    angle: shot.angle,
    cameraHeight: pick("cameraHeight", undefined, s.cameraHeight, HEIGHT_FOR[shot.angle] ?? "eye"),
    lensMm: pick("lensMm", undefined, s.lensMm, LENS_FOR[size]),
    third,
    facing,
    headroom: pick("headroom", undefined, s.headroom, size === "close" || size === "extreme_close" ? "tight" : isWideSize(size) && size !== "medium_wide" ? "generous" : "normal"),
    move: pick("move", undefined, s.move, presetFor(shot.cameraMove, shot.direction)),
    ...(shot.cameraMoveText ? { moveText: shot.cameraMoveText } : {}),
    ...(shot.framingText ? { framingText: shot.framingText } : {}),
    actionStart: s.actionStart ?? shot.firstFrame,
    action: shot.action,
    ...((s.actionEnd ?? shot.endState) ? { actionEnd: (s.actionEnd ?? shot.endState)! } : {}),
    ...(eyeLine ? { eyeLine } : {}),
    cameraLook,
    ...((s.mood ?? shot.emotion) ? { mood: (s.mood ?? shot.emotion)! } : {}),
    ...(shot.emotion ? { emotion: shot.emotion } : {}),
    negatives: [...new Set(negatives)],
    ...(shot.scriptText ? { scriptText: shot.scriptText } : {}),
    people,
    sources: src,
  };
}

/** A plan compiles its prompts from specs when it was planned as v2 (older plans keep their prompts and node hashes). */
export const usesSpec = (list: Pick<ShotList, "specVersion">) => list.specVersion === 2;

/**
 * Composition variety (Part B): no two consecutive shots in the same place share size + third + facing (the same picture twice).
 */
export function checkComposition(list: PlanLike): string[] {
  const shots = [...list.shots].sort((a, b) => a.order - b.order);
  const errors: string[] = [];
  for (let i = 1; i < shots.length; i++) {
    // only within one place: the same framing across a cut to a new place is a deliberate match cut (Shayan 2026-11-23)
    if (!shots[i]!.locationId || shots[i - 1]!.locationId !== shots[i]!.locationId) continue;
    const a = resolveSpec(list, shots[i - 1]!), b = resolveSpec(list, shots[i]!);
    if (a.size === b.size && a.third === b.third && a.facing === b.facing) {
      errors.push(`shots ${a.shotId} and ${b.shotId} follow each other with the same composition (size ${b.size}, subject in the ${b.third} third, facing ${b.facing}); change ${b.shotId}'s "spec.size", "spec.third" or "spec.facing"`);
    }
  }
  return errors;
}

/**
 * Screen direction within a place (Part B): the main subject faces the same way (screen-left or screen-right) in
 * every shot at one place, unless turning round is that shot's action (change.kind "action").
 */
export function checkScreenFacing(list: PlanLike): string[] {
  const errors: string[] = [];
  const shots = [...list.shots].sort((a, b) => a.order - b.order);
  const firstWay = new Map<string, { shotId: string; way: "left" | "right" }>();
  for (const shot of shots) {
    if (!shot.locationId || (!shot.characterIds.length && !shot.subjectIds.length)) continue;
    const r = resolveSpec(list, shot);
    if (r.facing !== "left" && r.facing !== "right") continue;
    const set = firstWay.get(shot.locationId);
    if (!set) { firstWay.set(shot.locationId, { shotId: shot.id, way: r.facing }); continue; }
    // back-to-back shots moving opposite ways ("direction") are already reported by checkContinuity's direction check
    const prev = shots[shots.indexOf(shot) - 1];
    const reported = prev?.id === set.shotId && prev.locationId === shot.locationId && ((prev.direction === "ltr" && shot.direction === "rtl") || (prev.direction === "rtl" && shot.direction === "ltr"));
    if (set.way !== r.facing && shot.change?.kind !== "action" && !reported) {
      errors.push(`shot ${shot.id} faces ${r.facing} but shot ${set.shotId} in the same place (${shot.locationId}) faces ${set.way}; keep one screen direction in a place (set ${shot.id} "spec.facing" to "${set.way}"), or make turning round the action of ${shot.id} (change.kind "action")`);
    }
  }
  return errors;
}

/**
 * Planner style "calm wide" (supervisor, 2026-11-22; off unless picked): mostly wide, locked-off shots with the
 * subject small, and exactly ONE close-up, the emotional hero shot.
 */
export function checkCalmWide(list: PlanLike): string[] {
  if (list.style !== "calm_wide") return [];
  const specs = [...list.shots].sort((a, b) => a.order - b.order).map((s) => resolveSpec(list, s));
  const errors: string[] = [];
  const close = specs.filter((s) => s.size === "close" || s.size === "extreme_close");
  if (close.length !== 1) errors.push(`calm wide style: exactly ONE close-up, the emotional hero shot (got ${close.length}${close.length ? `: ${close.map((s) => s.shotId).join(", ")}` : ""}); every other shot is wide or extreme wide`);
  const notWide = specs.filter((s) => !close.includes(s) && !isWideSize(s.size));
  if (notWide.length > Math.floor(specs.length / 4)) errors.push(`calm wide style: mostly wide shots, the subject small in the frame; make ${notWide.map((s) => s.shotId).join(", ")} wide or extreme wide ("spec.size")`);
  const moving = specs.filter((s) => s.move !== "static" && s.move !== "push_in" && s.move !== "pull_out" && !s.moveText);
  if (moving.length) errors.push(`calm wide style: the camera is locked off ("spec.move": "static", at most a slow push_in or pull_out); change ${moving.map((s) => s.shotId).join(", ")}`);
  return errors;
}
