import { filterTriggers, realisticPrompt } from "./realism";
import { isNear, isWideSize, SIZE_WORDS, WAN_MOVE, type ResolvedSpec } from "./shotSpec";

/**
 * Part B: the keyframe (FLUX) and Wan prompts COMPILED from a shot's resolved spec (shotSpec.ts), by code. Same spec
 * in, same prompt out. Positive phrasing only (FLUX has no negative prompt; Wan at guidance 1.0 ignores one), so the
 * spec's negatives go to compileNegative (stored on the job request for inspection), never into the prompt text.
 */

const ANGLE_WORDS: Record<ResolvedSpec["angle"], string> = { eye_level: "eye level", low: "low angle looking up", high: "high angle looking down", overhead: "overhead, looking straight down" };
const HEIGHT_WORDS: Record<ResolvedSpec["cameraHeight"], string> = { ground: "ground height", knee: "knee height", waist: "waist height", eye: "eye height", high: "above head height", overhead: "high overhead" };
const FACING_WORDS: Record<ResolvedSpec["facing"], string> = {
  toward: "facing the camera", away: "seen from behind, facing away from the camera", left: "facing screen-left, in profile",
  right: "facing screen-right, in profile", three_quarter: "in three-quarter view",
};
const HEADROOM_WORDS: Record<ResolvedSpec["headroom"], string> = { tight: "the top of the head close to the top edge of the frame", normal: "a little space above the head", generous: "plenty of open space above" };
const THIRD_WORDS: Record<ResolvedSpec["third"], string> = { left: "in the left third of the frame", centre: "in the centre of the frame", right: "in the right third of the frame" };

const trim = (t: string) => t.trim().replace(/[.\s]+$/, "");

/** The lens line: the spec's focal length with the look it gives (people at 50-85 mm keep natural proportions). */
export function lensLine(mm: number): string {
  if (mm <= 28) return `${mm}mm wide lens, deep focus, natural perspective with straight verticals`;
  if (mm <= 40) return `${mm}mm lens, deep but natural depth of field`;
  if (mm <= 60) return `${mm}mm lens from about three metres away, natural perspective and natural facial proportions, shallow depth of field`;
  return `${mm}mm portrait lens from about two metres away, natural facial proportions, shallow depth of field, eyes in focus`;
}

/** Who the composition is about: the people by name, else the subjects, else the place. */
function who(spec: ResolvedSpec): string {
  if (spec.wardrobe.length) return spec.wardrobe.map((w) => w.name).join(" and ");
  if (spec.subjects.length) return spec.subjects.map((x) => x.name).join(" and ");
  return "";
}

/** "Composition: a wide shot, eye level, camera at eye height; The Woman in the centre of the frame, seen from behind; ..." */
export function compositionLine(spec: ResolvedSpec): string {
  const subject = who(spec);
  const small = isWideSize(spec.size) && spec.size !== "medium_wide" && (spec.style === "calm_wide" || spec.size === "extreme_wide") ? ", small in the frame with the place filling most of the picture" : "";
  const placement = subject ? `; ${subject} ${THIRD_WORDS[spec.third]}${spec.people || spec.subjects.length ? `, ${FACING_WORDS[spec.facing]}` : ""}${small}; ${spec.people ? HEADROOM_WORDS[spec.headroom] : ""}` : "";
  return `Composition: ${SIZE_WORDS[spec.size]}, ${ANGLE_WORDS[spec.angle]}, the camera at ${HEIGHT_WORDS[spec.cameraHeight]}${placement}`.replace(/;\s*$/, "");
}

/** Where the eyes go (the eye-line rule, moved here from the keyframe prompt). */
function gazeLine(spec: ResolvedSpec, video: boolean): string | undefined {
  if (!spec.people || spec.cameraLook) return undefined;
  const target = trim(spec.eyeLine ?? "the action in front of them");
  if (video) return `Their eyes stay on ${target} the whole time, never on the camera`;
  if (spec.facing === "away") return `Seen from behind, the face turned away from the camera toward ${target}`;
  if (isNear(spec.size)) return `The face is in ${spec.facing === "left" || spec.facing === "right" ? "profile" : "three-quarter view or in profile"}, never square to the camera; the eyes look at ${target}, never into the lens`;
  return "Nobody looks into the camera: eyes stay on the action, the place or each other";
}

export interface KeyframeExtras {
  images?: string[]; // the "Image N is ..." lines, in the order the images are sent
  priorState?: string; // what earlier shots at this place left behind
  firstFrame?: string; // the node's own first frame (an edit on the canvas wins over the plan's)
}

/** The keyframe prompt, compiled from the spec. */
export function compileKeyframePrompt(spec: ResolvedSpec, x: KeyframeExtras = {}): string {
  const frame = trim(x.firstFrame ?? spec.actionStart);
  // Part C Script mode: the user's script for this shot, word for word, before the planner's first frame
  const scripted = spec.scriptText ? [`The script for this shot, word for word: ${trim(spec.scriptText)}`, `The first instant of it: ${frame}`] : [frame];
  const earlier = x.priorState ? [`Earlier in this scene: ${trim(x.priorState)}. Every object keeps the state it has by now: anything eaten, bitten, torn, opened, poured or moved stays that way`] : [];
  const gaze = gazeLine(spec, false);
  const subject = [
    ...(x.images ?? []), ...earlier,
    ...(spec.framingText ? [`Framing: ${spec.framingText}`] : []),
    ...(spec.moveText ? [`Camera: ${spec.moveText}, at its first instant`] : []),
    compositionLine(spec),
    ...scripted,
    ...(spec.emotion ? [`Expression: ${spec.emotion}, clearly visible on the face`] : []),
    ...(spec.mood && spec.mood !== spec.emotion ? [`Mood: ${spec.mood}`] : []),
    ...(gaze ? [gaze] : []),
    ...spec.wardrobe.map((w) => `The person: ${trim(w.look)}. Wardrobe, exactly the same in every shot: ${trim(w.outfit)}`),
    ...spec.subjects.map((s) => `In the frame: ${s.name}: ${trim(s.description)}`),
    ...spec.anchors.map((a) => `Continuity: ${trim(a)}, exactly as in every other shot`),
    ...(spec.negatives.includes("people") && !spec.people ? ["The place is empty: only the place itself is in the frame"] : []),
  ].map(trim).filter(Boolean).join(". ");
  const p = spec.place;
  const light = [
    spec.light ? `Light, the same in every shot of this scene: ${trim(spec.light)}` : "",
    spec.time && !(spec.light ?? "").toLowerCase().includes(spec.time) ? `Time of day: ${spec.time}` : "",
    spec.lightChange ? `By this shot: ${trim(spec.lightChange)}` : "",
  ].filter(Boolean).join(". ");
  return realisticPrompt({
    subject,
    setting: p ? `Setting${p.interior === false ? ", outdoors in the open air" : ""}: ${p.name}: ${trim(p.description)}${p.crowd ? ". Bystanders in the background" : ""}` : undefined,
    light: light || undefined,
    extra: [lensLine(spec.lensMm)],
  });
}

/** The Wan prompt, compiled from the spec: the camera move first, one clear motion, its end state, then the locks. */
export function compileVideoPrompt(spec: ResolvedSpec, x: { action?: string } = {}): string {
  // the user's own camera words win over the preset's wording (verbatim, R1)
  const camera = spec.moveText?.trim() ? spec.moveText.trim() : WAN_MOVE[spec.move];
  const subject = who(spec);
  const frame = `${SIZE_WORDS[spec.size].replace(/ \(.*\)$/, "")}, ${ANGLE_WORDS[spec.angle]}${subject ? `, ${subject} ${THIRD_WORDS[spec.third]}${spec.people || spec.subjects.length ? `, ${FACING_WORDS[spec.facing]}` : ""}` : ""}`;
  const gaze = gazeLine(spec, true);
  const parts = [
    `Camera: ${trim(camera)}`,
    ...(spec.framingText ? [`Framing: ${spec.framingText}`] : []),
    frame.charAt(0).toUpperCase() + frame.slice(1),
    trim(x.action ?? spec.action),
    ...(spec.actionEnd ? [`It ends with: ${trim(spec.actionEnd)}`] : []),
    ...(gaze ? [gaze] : []),
    ...spec.wardrobe.map((w) => `${w.name} wears exactly: ${trim(w.outfit)}`),
    ...spec.anchors.map((a) => `Continuity: ${trim(a)}`),
    ...(spec.light ? [`Light, the same throughout the shot: ${trim(spec.light)}`] : []),
    ...(spec.lightChange ? [`The light changes only gently and naturally: ${trim(spec.lightChange)}`] : []),
    ...(spec.mood ? [`Mood: ${trim(spec.mood)}`] : []),
    ...(spec.style === "calm_wide" ? ["Calm, quiet pace"] : []),
    lensLine(spec.lensMm),
    "Natural, unhurried movement, realistic physics. Live-action footage",
  ];
  return filterTriggers(parts.map(trim).filter(Boolean).map((t) => `${t}.`).join(" "));
}

/** What must not appear (the spec's negatives + the lens look rule), for providers that take one and for inspection. */
export function compileNegative(spec: ResolvedSpec): string {
  return [...spec.negatives, ...(spec.people && !spec.cameraLook ? ["eye contact with the camera"] : [])].join(", ");
}
