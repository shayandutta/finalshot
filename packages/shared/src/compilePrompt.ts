import { styleKeyframeLines, styleVideoLines } from "./style/prompts";
import { filterTriggers, realisticPrompt } from "./realism";
import { characterDetailLine, LOOK_PRESETS, type LookPreset } from "./shortPrompt";
import { eraLine, extrasLine, extrasMotion, lifeLine, lifeMotion, surrealInFrame, surrealLine, surrealMotion } from "./world";
import { plannedTextLines, plannedTextMotion } from "./inPictureText";
import { actionPoseLine, fastActionShot, fastMoveWords, impactLine, REAL_TIME_PACE, stripSlowWords } from "./action";
import { cameraSplit, INTENSITY_WORDS, inState, isNear, isWideSize, SIZE_WORDS, splitStartAndChange, VEO_MOVE, WAN_MOVE, type ResolvedSpec } from "./shotSpec";

/**
 * Part B: the keyframe (FLUX) and Wan prompts COMPILED from a shot's resolved spec (shotSpec.ts), by code. Same spec
 * in, same prompt out. Positive phrasing only (FLUX has no negative prompt; Wan at guidance 1.0 ignores one), so the
 * spec's negatives go to compileNegative (stored on the job request; the checker uses them) and reach the KEYFRAME
 * prompt only as one short positive constraint ("The frame contains no ..."); the Wan prompt never sees them.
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
/** "a, b or c" */
export const listOr = (xs: string[]) => { const t = xs.map(trim).filter(Boolean); return t.length < 2 ? (t[0] ?? "") : `${t.slice(0, -1).join(", ")} or ${t[t.length - 1]}`; };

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

const HORIZON_WORDS: Record<NonNullable<ResolvedSpec["horizon"]>, string> = { low: "the horizon low in the frame, mostly sky above", middle: "the horizon across the middle of the frame", high: "the horizon high in the frame, mostly ground below" };

/** "Composition: a wide shot, eye level, camera at eye height; The Woman in the centre of the frame, seen from behind; ..." */
export function compositionLine(spec: ResolvedSpec): string {
  const subject = who(spec);
  // Part 2 item 3: "small in the frame" is a number the judge measures (at most 20% of the frame's height)
  const legacySmall = isWideSize(spec.size) && spec.size !== "medium_wide" && (spec.style === "calm_wide" || spec.size === "extreme_wide");
  const small = spec.subjectMaxPct ? `, small in the frame: at most ${spec.subjectMaxPct === 20 ? "one fifth" : `${spec.subjectMaxPct}%`} of the frame's height, with the place filling most of the picture`
    : legacySmall ? ", small in the frame with the place filling most of the picture" : "";
  const placement = subject ? `; ${subject} ${THIRD_WORDS[spec.third]}${spec.people || spec.subjects.length ? `, ${FACING_WORDS[spec.facing]}` : ""}${small}; ${spec.people ? HEADROOM_WORDS[spec.headroom] : ""}` : "";
  // Part 2 item 2: the layout varies across a repeated motif (horizon height, leading lines)
  const layout = [spec.horizon ? HORIZON_WORDS[spec.horizon] : "", spec.leadingLines ? `${trim(spec.leadingLines)} leading the eye to ${subject || "the centre of interest"}` : ""].filter(Boolean).join("; ");
  return `Composition: ${SIZE_WORDS[spec.size]}, ${ANGLE_WORDS[spec.angle]}, the camera at ${HEIGHT_WORDS[spec.cameraHeight]}${placement}`.replace(/;\s*$/, "") + (layout ? `; ${layout}` : "");
}

/** Portal film: the keep list split into the props (stay exactly) and the people (a turn reveal turns them). */
function splitKeep(spec: ResolvedSpec): { props: string[]; people: string[] } {
  const names = new Set(spec.wardrobe.map((w) => w.name));
  const keep = spec.anchorKeep ?? [];
  return { props: keep.filter((k) => !names.has(k)), people: keep.filter((k) => names.has(k)) };
}
/** "the door and Mira" (and-joined). */
const listAnd = (xs: string[]) => { const t = xs.map(trim).filter(Boolean); return t.length < 2 ? (t[0] ?? "") : `${t.slice(0, -1).join(", ")} and ${t[t.length - 1]}`; };
/** Portal film: what holds still across a world swap (the next shot's keep list, else this shot's props + people). */
const anchored = (spec: ResolvedSpec) => listAnd(spec.anchorKeep?.length ? spec.anchorKeep : [...spec.subjects.map((x) => x.name), ...spec.wardrobe.map((w) => w.name)]) || "the subject";

/**
 * Portal film (world_swap): the keyframe line of the shot after a world swap (its keyframe is made by editing the
 * previous shot's keyframe; this line also stands alone when the edit has no image). Pure.
 */
export function worldSwapLine(spec: ResolvedSpec): string | undefined {
  if (!spec.anchorFrom) return undefined;
  if (spec.transitionIn === "turn_reveal") {
    const { props, people } = splitKeep(spec);
    return `Turn reveal: ${listAnd(people) || "the person"} has just turned around${spec.handover ? ` (${trim(spec.handover)})` : ""}, now ${FACING_WORDS[spec.facing]}, at the same position in the frame and the same size, in the same clothes${props.length ? `; ${listAnd(props)} stay exactly as at the previous shot's last instant` : ""}; the world around them has changed: this place, its light and its life`;
  }
  return `World swap: ${anchored(spec)} stay exactly as at the previous shot's last instant${spec.handover ? ` (${trim(spec.handover)})` : ""}: the same position in the frame, the same size, pose and clothes, the light falling on them from the same direction; only the world around them is new: this place, its light and its life`;
}

/**
 * Portal film: the "Image N" line for the anchor-locked keyframe (the shot after a world swap is made by EDITING the
 * previous shot's keyframe, sent as Image N): what stays exactly as it is, and the new world that replaces the rest. Pure.
 */
export function anchorEditLine(n: number, spec: ResolvedSpec): string {
  const p = spec.place;
  const world = [
    p ? `${p.name}: ${trim(p.description)}${placeLifeText(p)}` : "",
    spec.light ? `the light: ${trim(spec.light)}` : "",
    spec.lightChange ? `by now: ${trim(spec.lightChange)}` : "",
    ...surrealInFrame(spec.surreal).map((x) => trim(surrealLine(x))),
  ].map(trim).filter(Boolean).join("; ");
  if (spec.transitionIn === "turn_reveal") {
    const { props, people } = splitKeep(spec);
    const who = listAnd(people) || "the person";
    return `Image ${n} is the previous shot's frame: ${props.length ? `keep ${listAnd(props)} exactly as in Image ${n} — same position, size, light direction on it — ` : ""}keep ${who} at the same position and size in the same clothes, now turned around, ${FACING_WORDS[spec.facing]} — and replace everything else with: ${world || "this shot's place"}`;
  }
  return `Image ${n} is the previous shot's frame: keep ${anchored(spec)} exactly as in Image ${n} — same position, size, pose, clothes, light direction on them — and replace everything else with: ${world || "this shot's place"}`;
}

/** Portal film: the video line on either side of a world swap (the camera locked off, the anchor holding still). Pure. */
export function worldSwapMotion(spec: ResolvedSpec): string[] {
  return [
    ...(spec.transitionOut === "world_swap" ? [`The camera does not move; at the end ${anchored(spec)} hold still exactly where they are in the frame`] : []),
    ...(spec.transitionOut === "turn_reveal" ? [`The camera does not move; ${who(spec) || "the person"} turns around in place, without stepping away`] : []),
    ...(spec.anchorFrom ? [`${anchored(spec)} start exactly where they are in the first frame`.replace(/^./, (c) => c.toUpperCase())] : []),
  ];
}

/** Part 2 item 7: the hero close-up's look (85 mm, shallow depth of field, light motivated by a real source in the scene). */
export function heroLine(spec: ResolvedSpec): string {
  const source = spec.light ? `the light motivated by the scene's own light (${trim(spec.light)})` : "the light motivated by a real source in the scene, falling softly across the face";
  return `Hero close-up: an 85mm portrait-lens look, very shallow depth of field, the background melting into soft out-of-focus shapes, ${source}`;
}

/**
 * Part 2 item 8: 1-2 concrete, energetic environment motions for every Wan prompt, chosen by code from the place and
 * its light (first matches win; same spec, same words). Wan animates what the prompt names: without them the world froze.
 */
const ENV_MOTIONS: [RegExp, string][] = [
  [/\b(?:rain|drizzle|downpour|storm)\b/i, "rain streaks down through the light and splashes on the ground"],
  [/\b(?:snow|blizzard|snowy|frost)\b/i, "snowflakes blow across the frame in gusts"],
  [/\b(?:sea|ocean|waves?|surf|shore|beach|coast|cliff)\b/i, "waves roll in and break into white foam"],
  [/\b(?:lake|river|stream|water|harbou?r|canal)\b/i, "the water ripples and glints, the wind running across its surface"],
  [/\b(?:mist|fog|misty|foggy|haze|dawn|steam)\b/i, "mist drifts low across the ground"],
  [/\b(?:blossoms?|cherry|petals?|orchard|garden|flowers?)\b/i, "petals drift down and swirl past the lens"],
  [/\b(?:forest|woods?|trees?|autumn|leaves|park)\b/i, "wind gusts shake the branches and leaves flutter down past the lens"],
  [/\b(?:field|meadow|grass|prairie|steppe|wheat|hill)\b/i, "wind gusts ripple through the grass in waves"],
  [/\b(?:desert|dunes?|sand|salt flat)\b/i, "the wind blows thin streams of sand across the ground"],
  [/\b(?:street|city|market|station|road|traffic|crowd)\b/i, "people and cars pass close to the lens, blurred"],
  [/\b(?:candles?|fire|fireplace|lantern|torch|flames?)\b/i, "flames flicker and throw moving light"],
  [/\b(?:mountain|ridge|peak|pass|summit)\b/i, "clouds race across the sky and wind tugs at loose cloth"],
  [/\b(?:sky|clouds?|sunset|dusk|twilight)\b/i, "clouds drift steadily across the sky"],
];
export function environmentMotions(spec: Pick<ResolvedSpec, "place" | "light" | "time" | "people">): string[] {
  const text = [spec.place?.name, spec.place?.description, spec.light, spec.time].filter(Boolean).join(" ");
  const out: string[] = [];
  for (const [re, m] of ENV_MOTIONS) { if (out.length < 2 && re.test(text) && !out.includes(m)) out.push(m); }
  if (out.length) return out;
  return spec.place?.interior ? ["dust motes drift through the light and a curtain stirs in a draught"] : ["a breeze moves through the scene and the clouds drift"];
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
  memory?: string[]; // M2/M3 (MEMORY_PROMPTS=1): craft from similar approved shots, the approver's rejections and rules
}

/**
 * Realism block (Shayan 2026-11-23: contact sheet row B = klein base + this block wins). Light comes from the scene,
 * never from the references' studio light; light interaction, environment detail and film language.
 */
export const REALISM_BLOCK = [
  "The reference images give face, hair, clothes and objects only: ignore their studio light and plain backgrounds; all light comes from this scene",
  "Light interacts with everything: practical lights fall off quickly across faces, hands and the ground; a soft rim of sky light on hair and shoulders; soft contact shadows where feet and objects meet the ground",
  "Environment detail: real surface texture, footprints and small marks of use, clear depth layers from foreground to the far distance",
  "A 35mm film still: natural film grain, true colours, no colour filter, no glow, no painterly or CGI look",
];

/**
 * Batch 2: what the background people do around the main person (spec.crowd). passes = people walk past, some close to
 * the lens (foreground parallax); reacts = the main person moves THROUGH them and they react (an action-movie shot).
 */
export function crowdLine(spec: Pick<ResolvedSpec, "crowd" | "wardrobe" | "subjects">, video: boolean): string | undefined {
  if (!spec.crowd) return undefined;
  const subject = who(spec as ResolvedSpec) || "the main person";
  if (spec.crowd === "passes") return video ? "Background people walk past, some close to the lens in the foreground, soft and blurred, sliding across the frame (foreground parallax)"
    : "A passer-by close to the lens in the foreground, soft and out of focus, other people walking past behind";
  return video
    ? `${subject} weaves between the people and vehicles; the background people react as ${subject} passes: heads turn, someone steps aside, a cyclist swerves, a car brakes; people pass close to the lens in the foreground (foreground parallax)`
    : `${subject} moving through the people and traffic of the place; the people nearest react: one turns their head, one steps aside; a passer-by close to the lens in the foreground, soft and out of focus`;
}

/** A2: the place's life (or the older plans' crowd line) after its description. */
function placeLifeText(p: NonNullable<ResolvedSpec["place"]>): string {
  const extras = p.extras?.length ? `. ${extrasLine(p.extras)}` : "";
  if (p.life) return `. ${lifeLine(p.life)}${extras}`;
  return `${p.crowd ? ". Bystanders in the background" : ""}${extras}`;
}

/** The keyframe prompt, compiled from the spec. */
export function compileKeyframePrompt(spec: ResolvedSpec, x: KeyframeExtras = {}): string {
  const frame = trim(x.firstFrame ?? spec.actionStart);
  // Part C Script mode: the user's script for this shot, word for word, before the planner's first frame. Part 2
  // item 4: only its words up to the change (the keyframe is the START; "He opens it" goes to the video only)
  const scriptStart = spec.scriptText && spec.actionLater ? splitStartAndChange(spec.scriptText).start : spec.scriptText;
  const scripted = scriptStart ? [`${spec.actionLater ? "The opening moment of the script for this shot" : "The script for this shot"}, word for word: ${trim(scriptStart)}`, `The first instant of it: ${frame}`] : [frame];
  const states = new Map((spec.objectStates ?? []).map((o) => [o.id, o]));
  const earlier = x.priorState ? [`Earlier in this scene: ${trim(x.priorState)}`] : [];
  const gaze = gazeLine(spec, false);
  const subject = [
    ...(x.images ?? []), ...earlier,
    ...(spec.framingText ? [`Framing: ${spec.framingText}`] : []),
    ...(spec.moveText ? [`Camera: ${spec.moveText}, at its first instant`] : []),
    compositionLine(spec),
    // ads gaps #2/#3: the scene's blocking, restated for this angle (positions, eye lines, props, signs)
    ...(spec.blocking ?? []),
    // Part 3: a match cut starts in the previous shot's end pose and shape (another world); a push-through emerges
    ...(spec.transitionIn === "match_cut" && spec.handover ? [`Match cut: the same pose, outline and position in the frame as the previous shot's last instant (${trim(spec.handover)}), here in this new place`] : []),
    ...(spec.transitionIn === "push_through" && spec.handover ? [`The frame opens very close on the same kind of thing the previous shot pushed into (${trim(spec.handover)}), the scene beyond it`] : []),
    ...(worldSwapLine(spec) ? [worldSwapLine(spec)!] : []),
    ...scripted,
    ...spec.wardrobe.map((w) => `The person: ${trim(w.look)}. Wardrobe, exactly the same in every shot: ${trim(w.outfit)}${w.state ? `. Wardrobe state, as in the shots before: ${trim(w.state)}` : ""}`),
    // a held prop is held: the hand visibly grips it (a floating umbrella over a man with both hands down passed, 2026-11-23)
    ...(spec.held ?? []).map((o) => `The ${o} is held in a hand, the fingers visibly wrapped around it`),
    // E: declared surreal elements, with physics wording (shadows, reflections, the scene's light, haze)
    ...surrealInFrame(spec.surreal).map(surrealLine),
    // G: what is behind the subject in this shot (another side of the place than the shot before)
    ...(spec.background ? [`Behind ${who(spec) || "the subject"}: ${trim(spec.background)}`] : []),
    ...(crowdLine(spec, false) ? [crowdLine(spec, false)!] : []),
    ...(spec.emotion ? [`Expression: ${spec.emotion}, clearly visible on the face`] : []),
    ...(spec.mood && spec.mood !== spec.emotion ? [`Mood: ${spec.mood}`] : []),
    ...(gaze ? [gaze] : []),
    // an object whose start state differs from its reference is described in words, in that state (its image is not sent)
    ...spec.subjects.map((s) => { const o = states.get(s.id); return o ? `In the frame: ${s.name}, ${o.start} at this instant: ${trim(inState(s.description, s.name, { start: o.start, reference: o.reference ?? "" }))}` : `In the frame: ${s.name}: ${trim(s.description)}`; }),
    // ads gap #8: the planned writing, word for word
    ...plannedTextLines(spec.text),
    ...(spec.hero ? [heroLine(spec)] : []),
    // action style: an attack / impact frame is committed physical action (the hidden-camera acting rule is relaxed there)
    ...(actionPoseLine(spec) ? [actionPoseLine(spec)!] : []),
    // F: the film's period
    ...(spec.era ? [eraLine(spec.era)] : []),
    ...spec.anchors.map((a) => `Continuity: ${trim(a)}, exactly as in every other shot`),
    ...(spec.negatives.includes("people") && !spec.people ? ["The place is empty: only the place itself is in the frame"] : []),
    // klein has no negative prompt: "Must not appear" becomes one positive constraint sentence
    ...(negativesFor(spec).length ? [`The frame contains no ${listOr(negativesFor(spec).map((n) => n.trim().replace(/^(a|an|the|any)\s+/i, "")))}`] : []),
  ].map(trim).filter(Boolean).join(". ");
  const p = spec.place;
  const light = [
    spec.light ? `Light, the same in every shot of this scene: ${trim(spec.light)}` : "",
    spec.time && !(spec.light ?? "").toLowerCase().includes(spec.time) ? `Time of day: ${spec.time}` : "",
    spec.lightChange ? `By this shot: ${trim(spec.lightChange)}` : "",
  ].filter(Boolean).join(". ");
  // 2026-11-23 (close-up came out illustrated): klein reads ~512 text tokens, so the film look goes FIRST and the prompt
  // keeps a ~1900-character budget; close-ups get a short background line (the place is out of focus anyway)
  const near = spec.size === "close" || spec.size === "extreme_close";
  const fullSetting = p ? `Setting${p.interior === false ? ", outdoors in the open air" : ""}: ${p.name}: ${trim(p.description)}${placeLifeText(p)}${spec.setDressing ? `. Set dressing: ${trim(spec.setDressing)}` : ""}` : undefined;
  const shortSetting = p ? `Background, out of focus: ${p.name}, ${firstSentence(p.description)}` : undefined;
  const build = (setting: string | undefined, extra: string[]) => realisticPrompt({ medium: LOOK_HEAD, subject, setting, light: light || undefined, extra });
  const tries = [
    build(near ? shortSetting : fullSetting, [lensLine(spec.lensMm), ...REALISM_BLOCK]),
    build(near ? shortSetting : fullSetting, [lensLine(spec.lensMm), REALISM_BLOCK[0]!]),
    build(shortSetting, [lensLine(spec.lensMm)]),
  ];
  const fit = tries.find((t) => t.length <= PROMPT_BUDGET);
  if (fit) return fit;
  // still too long: shorten the subject's tail (mood, crowd, era, continuity lines come last), never the light or the look
  const last = tries[tries.length - 1]!;
  const keep = Math.max(400, subject.length - (last.length - PROMPT_BUDGET) - 20);
  return realisticPrompt({ medium: LOOK_HEAD, subject: cutAtSentence(subject, keep), setting: shortSetting, light: light || undefined, extra: [lensLine(spec.lensMm)] });
}

/**
 * Pipeline parity P1 (2026-11-23): the keyframe prompt for Gemini's image models. A large model reads the whole
 * prompt, so no budget games; it gets a short photographic brief instead of a pile of realism adjectives (the AI
 * look): references ("Image N"), the camera, the script's words, the people, the place, the light, then ONE fixed
 * film-look preset (Higgsfield method). The same spec fields as compileKeyframePrompt, minus the klein workarounds.
 */
export function compileGeminiKeyframePrompt(spec: ResolvedSpec, x: KeyframeExtras = {}): string {
  const frame = trim(x.firstFrame ?? spec.actionStart);
  const scriptStart = spec.scriptText && spec.actionLater ? splitStartAndChange(spec.scriptText).start : spec.scriptText;
  const states = new Map((spec.objectStates ?? []).map((o) => [o.id, o]));
  const gaze = gazeLine(spec, false);
  const p = spec.place;
  const near = spec.size === "close" || spec.size === "extreme_close";
  const camera = [
    `A still frame from a feature film. ${compositionLine(spec).replace(/^Composition: /, "")}, ${spec.lensMm}mm lens${spec.lensMm >= 60 ? ", shallow depth of field" : ""}`,
    ...(spec.framingText ? [`Framing: ${trim(spec.framingText)}`] : []),
    ...(spec.moveText ? [`The camera ${trim(spec.moveText).replace(/^the camera /i, "")}; this is its first instant`] : []),
  ];
  const lines = [
    ...(x.images ?? []),
    ...camera,
    ...(x.priorState ? [`Earlier in this scene: ${trim(x.priorState)}`] : []),
    ...(spec.blocking ?? []),
    ...(spec.transitionIn === "match_cut" && spec.handover ? [`Match cut: the same pose, outline and position in the frame as the previous shot's last instant (${trim(spec.handover)}), here in this new place`] : []),
    ...(spec.transitionIn === "push_through" && spec.handover ? [`The frame opens very close on the same kind of thing the previous shot pushed into (${trim(spec.handover)}), the scene beyond it`] : []),
    ...(worldSwapLine(spec) ? [worldSwapLine(spec)!] : []),
    ...(scriptStart ? [trim(scriptStart), `This frame is the first instant: ${frame}`] : [frame]),
    ...spec.wardrobe.map((w) => `${w.name}: ${trim(w.look)}, wearing ${trim(w.outfit)}${w.state ? ` (${trim(w.state)})` : ""}`),
    ...(spec.held ?? []).map((o) => `The ${o} is held in a hand`),
    ...surrealInFrame(spec.surreal).map(surrealLine),
    ...(spec.background ? [`Behind ${who(spec) || "the subject"}: ${trim(spec.background)}`] : []),
    ...(crowdLine(spec, false) ? [crowdLine(spec, false)!] : []),
    ...(spec.emotion ? [`Expression: ${spec.emotion}`] : []),
    ...(gaze ? [gaze] : []),
    ...(actionPoseLine(spec) ? [actionPoseLine(spec)!] : []),
    ...spec.subjects.map((s) => { const o = states.get(s.id); return o ? `${s.name}, ${o.start} at this instant: ${trim(inState(s.description, s.name, { start: o.start, reference: o.reference ?? "" }))}` : `${s.name}: ${trim(s.description)}`; }),
    ...plannedTextLines(spec.text),
    ...(spec.era ? [eraLine(spec.era)] : []),
    ...(p ? [near ? `Background, out of focus: ${p.name}, ${firstSentence(p.description)}` : `The place: ${p.name}, ${trim(p.description)}${placeLifeText(p)}${spec.setDressing ? `. ${trim(spec.setDressing)}` : ""}`] : []),
    ...(spec.light ? [`Light: ${trim(spec.light)}${spec.time && !spec.light.toLowerCase().includes(spec.time) ? `, ${spec.time}` : ""}`] : spec.time ? [`Time of day: ${spec.time}`] : []),
    ...(spec.lightChange ? [`By now: ${trim(spec.lightChange)}`] : []),
    ...(spec.negatives.includes("people") && !spec.people ? ["Nobody else is in the frame"] : []),
    ...(negativesFor(spec).length ? [`No ${listOr(negativesFor(spec).map((n) => n.trim().replace(/^(a|an|the|any)\s+/i, "")))} in the frame`] : []),
    ...(spec.people > 0 ? [characterDetailLine(spec.size, spec.facing)] : []),
    ...(x.memory ?? []),
    LOOK_PRESETS[spec.look ?? lookFor(spec)], // E3: an ad uses its chosen look
    ...(spec.styleBible ? styleKeyframeLines(spec.styleBible) : []), // gap #7: the film's style bible
    spec.text?.length ? "No other text, captions or watermarks" : "No text, captions or watermarks",
  ];
  return lines.map(trim).filter(Boolean).join(". ") + ".";
}

/** The film-look preset for a shot: night -> sodium night, golden hour / sunset -> golden handheld, else daylight. */
export function lookFor(spec: Pick<ResolvedSpec, "light" | "time">): LookPreset {
  const t = `${spec.light ?? ""} ${spec.time ?? ""}`.toLowerCase();
  if (/\bnight|midnight|neon|street ?lamp|moonlit\b/.test(t)) return "night-sodium";
  if (/golden|sunset|sunrise|dusk|low sun|evening sun/.test(t)) return "golden-handheld";
  return "35mm-daylight";
}

/** ~400 tokens: what klein's text encoder reliably reads (the realism lines used to fall off the end). */
export const PROMPT_BUDGET = 1900;
/** The film look, said first so it is never truncated. */
export const LOOK_HEAD = "A real candid 35mm film still, true muted colours, natural skin texture with pores and fine lines, no retouching, no beauty filter, no glow, not an illustration or a render";
function firstSentence(t: string): string { const m = trim(t).match(/^[^.]*\./); return trim(m ? m[0] : t).slice(0, 160); }
function cutAtSentence(t: string, max: number): string { const cut = t.slice(0, max); const i = cut.lastIndexOf(". "); return i > max * 0.6 ? cut.slice(0, i + 1) : cut; }

/** The Wan prompt, compiled from the spec: the camera move first, one clear motion, its end state, then the locks. */
export function compileVideoPrompt(spec: ResolvedSpec, x: { action?: string } = {}): string {
  // the user's own camera words win over the preset's wording (verbatim, R1); Part 8: an editor (POST) move is not
  // generated: the clip gets the generation move's words (a crash zoom is cut from a locked-off clip)
  // research item 8: an action-style fast / contact shot drops "slowly" from the move words (the user's own words stay)
  const fast = fastActionShot(spec);
  const camera = spec.moveText?.trim() ? spec.moveText.trim() : fast ? fastMoveWords(WAN_MOVE[cameraSplit(spec).generate]) : WAN_MOVE[cameraSplit(spec).generate];
  const subject = who(spec);
  const frame = `${SIZE_WORDS[spec.size].replace(/ \(.*\)$/, "")}, ${ANGLE_WORDS[spec.angle]}${subject ? `, ${subject} ${THIRD_WORDS[spec.third]}${spec.people || spec.subjects.length ? `, ${FACING_WORDS[spec.facing]}` : ""}` : ""}`;
  const gaze = gazeLine(spec, true);
  // Part 3: a push-through ends pushing INTO an object; the next shot emerges from the same object
  const through = [
    ...(spec.transitionIn === "push_through" ? [`The shot begins pulled back out of ${trim(spec.actionStart).replace(/^./, (c) => c.toLowerCase())}, the camera emerging from it`] : []),
    ...(spec.transitionOut === "push_through" ? [`The camera keeps pushing forward until ${spec.actionEnd ? trim(spec.actionEnd).replace(/^./, (c) => c.toLowerCase()) : "the object in front of it"} fills the whole frame`] : []),
  ];
  const parts = [
    `Camera: ${trim(camera)}`,
    ...through,
    ...worldSwapMotion(spec),
    ...(spec.framingText ? [`Framing: ${spec.framingText}`] : []),
    frame.charAt(0).toUpperCase() + frame.slice(1),
    trim(x.action ?? spec.action),
    // Part 2 item 4: the change the keyframe left out (the script's later words) happens here
    ...(spec.actionLater && !(x.action ?? spec.action).toLowerCase().includes(trim(spec.actionLater).toLowerCase()) ? [`Then: ${trim(spec.actionLater)}`] : []),
    ...(spec.actionEnd ? [`It ends with: ${trim(spec.actionEnd)}`] : []),
    ...(fast && impactLine(spec) ? [impactLine(spec)!] : []),
    ...(spec.styleBible ? styleVideoLines(spec.styleBible) : []), // gap #7
    `${spec.people || spec.subjects.length ? "Around them" : "In the scene"}: ${environmentMotions(spec).join("; ")}`,
    // A2: the place's everyday life moves in the background (people walking past, cars passing)
    ...(spec.place?.life ? [lifeMotion(spec.place.life)] : []),
    ...(crowdLine(spec, true) ? [crowdLine(spec, true)!] : []),
    // E: declared surreal elements move as planned; F: the same background extras, the film's period
    ...(spec.surreal ?? []).map(surrealMotion),
    ...(spec.place?.extras?.length ? [extrasMotion(spec.place.extras)] : []),
    ...(spec.era ? [eraLine(spec.era)] : []),
    ...(gaze ? [gaze] : []),
    ...spec.wardrobe.map((w) => `${w.name} wears exactly: ${trim(w.outfit)}${w.state ? `; ${trim(w.state)} throughout` : ""}`),
    ...(spec.held ?? []).map((o) => `The ${o} stays in the hand that holds it`),
    ...(plannedTextMotion(spec.text) ? [plannedTextMotion(spec.text)!] : []),
    ...spec.anchors.map((a) => `Continuity: ${trim(a)}`),
    ...(spec.light ? [`Light, the same throughout the shot: ${trim(spec.light)}`] : []),
    ...(spec.lightChange ? [`The light changes only gently and naturally: ${trim(spec.lightChange)}`] : []),
    ...(spec.mood ? [`Mood: ${trim(spec.mood)}`] : []),
    ...(spec.style === "calm_wide" ? ["Calm, quiet pace"] : []),
    lensLine(spec.lensMm),
    // C7: the action's intensity (calm / brisk / fast)
    ...(fast ? [REAL_TIME_PACE] : []),
    `${INTENSITY_WORDS[fast ? "fast" : spec.intensity ?? "calm"]}. Live-action footage`,
  ];
  return filterTriggers(fastWords(fast, parts.map(trim).filter(Boolean).map((t) => `${t}.`), spec.moveText));
}

const TEXT_NEGATIVE = /\b(?:text|signs?|lettering|letters|writing|words|captions?)\b/i;
/** The spec's negatives; with planned in-picture text (gap #8), a "no text / signs" negative would fight it and is dropped. */
function negativesFor(spec: ResolvedSpec): string[] {
  return spec.text?.length ? spec.negatives.filter((n) => !TEXT_NEGATIVE.test(n)) : spec.negatives;
}

/** What must not appear (the spec's negatives + the lens look rule), for providers that take one and for inspection. */
export function compileNegative(spec: ResolvedSpec): string {
  return [...negativesFor(spec), ...(spec.people && !spec.cameraLook ? ["eye contact with the camera"] : [])].join(", ");
}

/**
 * Part 6 / A1: the Veo 3.1 prompt for a Veo clip (the hero close-up, or every shot with PREMIUM_VIDEO=all), from the same spec as the Wan prompt. The approved
 * keyframe is the first frame (image-to-video), so the prompt only says what MOVES: camera, action, light; Veo follows a
 * short cinematic prompt better than Wan's long lock list, and takes the spec's negatives as its own negative prompt
 * (compileNegative). Silent: the film has its own sound (generateAudio false), so no speech or music words.
 */
export function compileVeoPrompt(spec: ResolvedSpec, x: { action?: string } = {}): string {
  // A1: the generation move as a Veo camera phrase (VEO_MOVE); POST moves stay the editor's; the user's words win
  const fast = fastActionShot(spec);
  const camera = spec.moveText?.trim() ? spec.moveText.trim() : fast ? fastMoveWords(VEO_MOVE[cameraSplit(spec).generate]) : VEO_MOVE[cameraSplit(spec).generate];
  const action = trim(x.action ?? spec.action);
  const gaze = gazeLine(spec, true);
  const parts = [
    "Cinematic live-action shot that starts exactly on the given image and keeps every face, hairstyle, outfit and object exactly as in it",
    `Camera: ${trim(camera)}`,
    ...worldSwapMotion(spec),
    ...(action ? [`Action: ${action}`] : []),
    ...(spec.actionLater && !action.toLowerCase().includes(trim(spec.actionLater).toLowerCase()) ? [`Then: ${trim(spec.actionLater)}`] : []),
    ...(spec.actionEnd ? [`It ends with: ${trim(spec.actionEnd)}`] : []),
    ...(fast && impactLine(spec) ? [impactLine(spec)!] : []),
    ...(gaze ? [gaze] : []),
    ...(spec.held ?? []).map((o) => `The ${o} stays in the hand that holds it`),
    // A2: the place's everyday life keeps moving behind the action
    ...(spec.place?.life ? [lifeMotion(spec.place.life)] : []),
    ...(crowdLine(spec, true) ? [crowdLine(spec, true)!] : []),
    ...(spec.surreal ?? []).map(surrealMotion),
    ...(spec.place?.extras?.length ? [extrasMotion(spec.place.extras)] : []),
    ...(spec.era ? [eraLine(spec.era)] : []),
    ...(plannedTextMotion(spec.text) ? [plannedTextMotion(spec.text)!] : []),
    ...(spec.light ? [`Light: ${trim(spec.light)}`] : []),
    ...(spec.lightChange ? [`The light changes only gently: ${trim(spec.lightChange)}`] : []),
    ...(spec.mood ? [`Mood: ${trim(spec.mood)}`] : []),
    lensLine(spec.lensMm),
    ...(fast ? [REAL_TIME_PACE] : []),
    `${INTENSITY_WORDS[fast ? "fast" : spec.intensity ?? "calm"]}. ${spec.text?.length ? "No subtitles or captions, no cuts" : "No text, no subtitles, no cuts"}`,
  ];
  return filterTriggers(fastWords(fast, parts.map(trim).filter(Boolean).map((t) => `${t}.`), spec.moveText));
}

/**
 * Research item 8: a fast-action shot's video prompt without the slow / dreamy / cinematic words (they average the
 * motion down); the user's own camera words stay verbatim (R1). Any other shot: the sentences joined as before.
 */
function fastWords(fast: boolean, sentences: string[], moveText?: string): string {
  if (!fast) return sentences.join(" ");
  const keep = moveText?.trim() ? `Camera: ${trim(moveText.trim())}.` : undefined;
  return sentences.map((t) => (t === keep ? t : stripSlowWords(t))).filter((t) => t && t !== ".").join(" ");
}
