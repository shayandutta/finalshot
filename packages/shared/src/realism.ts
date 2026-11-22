/**
 * Realism pass (QUICKSTART_MASTERPLAN §5.10): small image models drift to illustration when
 * prompts carry "cartoon trigger" words or never say what medium they are. Every image and
 * video prompt goes through `realisticPrompt`: triggers rewritten, medium stated first,
 * cinematography and texture cues added.
 */

/** Trigger word -> neutral replacement ("" = drop). Whole words, case-insensitive. */
export const CARTOON_TRIGGERS: [RegExp, string][] = [
  [/\bcharacter (?:reference )?sheets?\b/gi, "reference photo"],
  [/\bturn-?arounds?\b/gi, ""],
  [/\bconcept art\b/gi, ""],
  [/\bcharacters\b/gi, "people"],
  [/\bcharacter\b/gi, "person"],
  [/\bcozy\b|\bcosy\b/gi, "lived-in"],
  [/\bcute\b|\badorable\b|\bwhimsical\b|\bstorybook\b|\bkawaii\b|\bchibi\b/gi, ""],
  [/\banime\b|\bmanga\b|\bcartoon(?:ish|y)?\b|\billustrat(?:ed|ion)\b|\bdrawn\b/gi, ""],
  [/\bvibrant\b/gi, "natural"],
];

/** Rewrite or drop cartoon triggers, then tidy the punctuation the edits leave behind. */
export function filterTriggers(text: string): string {
  let out = text;
  for (const [re, to] of CARTOON_TRIGGERS) out = out.replace(re, to);
  return out
    .replace(/\s{2,}/g, " ")
    .replace(/\s+([.,;:])/g, "$1")
    .replace(/([.,;:])\1+/g, "$1") // "..", ",,"
    .replace(/\.\s*\./g, ".")
    .replace(/,\s*\./g, ".")
    .trim();
}

/** The words a cleaned prompt must not contain (used by tests and the run-report audit). */
export function triggersIn(text: string): string[] {
  return CARTOON_TRIGGERS.flatMap(([re]) => text.match(new RegExp(re.source, "gi")) ?? []);
}

export type Camera = "wide" | "medium" | "close" | "over_shoulder";

/**
 * The Look (ROADMAP R2): the medium and the photographic texture only. Light, framing and acting
 * are NOT fixed phrases any more: light comes from each location's own "light" field, framing from
 * the shot's camera size, behaviour from the shot itself. (A fixed "light from a window" sentence on
 * every prompt turned an outdoor cliff into a room: Mountain Wanderer, 2026-11-20.)
 */
export const PHOTOGRAPHIC_LOOK = {
  id: "photographic",
  medium: "Candid 35mm film photograph",
  texture: "natural skin texture with pores and small imperfections, stray hairs, fabric creases, subtle film grain",
} as const;

export const LENS: Record<Camera, string> = {
  wide: "35mm lens, deep but natural depth of field",
  // people in medium/close shots: a natural 50-85 mm look from a normal distance (Ridge at Dawn s3 came out
  // ultra-wide and distorted). Written positively: image and video models ignore "no fisheye".
  medium: "50mm lens from about three metres away, natural perspective and natural facial proportions, shallow depth of field",
  close: "85mm portrait lens from about two metres away, natural facial proportions, shallow depth of field, eyes in focus",
  over_shoulder: "50mm lens over the shoulder from a normal distance, natural perspective, shallow depth of field",
};

const sentence = (s: string) => {
  const t = s.trim().replace(/[.\s]+$/, "");
  return t ? `${t}.` : "";
};

/**
 * FLUX.2 dialect: natural-language sentences, MEDIUM FIRST (FLUX.2 has no negative prompt, so
 * every avoidance is phrased positively): medium -> subject/action -> setting -> its light -> lens -> texture.
 */
export function realisticPrompt(parts: { medium?: string; subject: string; setting?: string; light?: string; camera?: Camera; extra?: string[] }): string {
  const L = PHOTOGRAPHIC_LOOK;
  return filterTriggers([
    sentence(parts.medium ?? L.medium),
    sentence(parts.subject),
    parts.setting ? sentence(parts.setting) : "",
    parts.light ? sentence(parts.light) : "",
    parts.camera ? sentence(LENS[parts.camera]) : "",
    sentence(L.texture),
    ...(parts.extra ?? []).map(sentence),
  ].filter(Boolean).join(" "));
}

/** One plain phrase per camera move, used when the user didn't name the move in their own words. */
export const CAMERA_MOVE_PHRASE: Record<string, string> = {
  static: "a locked-off static camera",
  pan: "a slow pan",
  tilt: "a slow tilt",
  dolly_in: "a slow dolly in towards the subject",
  dolly_out: "a slow dolly out away from the subject",
  truck: "a slow sideways tracking move",
  pedestal: "the camera rises slowly",
  crane: "a slow crane move rising over the scene",
  orbit: "the camera orbits slowly around the subject",
  helical: "the camera circles around the subject while slowly rising, a helical move",
  tracking: "the camera tracks alongside the subject",
  drone: "an aerial drone shot following from above",
  handheld: "a handheld camera",
};

/**
 * Wan / FastWan dialect (ViMax motion_desc): the camera move, then ONE simple, physically clear
 * subject motion. The user's own camera words go in unchanged (`moveText`); otherwise the plan's
 * move. Never a stock camera phrase. Positive phrasing only (guidance 1.0: negatives do nothing).
 */
export function motionPrompt(action: string, move?: string, moveText?: string, framing?: string, scene: { light?: string; camera?: Camera; eyeLine?: string } = {}): string {
  const camera = moveText?.trim() ? moveText.trim() : CAMERA_MOVE_PHRASE[move ?? "static"] ?? CAMERA_MOVE_PHRASE.static!;
  // the user's own size/lens/speed words ("slow motion", "macro"), verbatim; then the scene's light line,
  // word for word as in the keyframe (Wan relit Ridge at Dawn without it), and the shot's lens
  const light = scene.light?.trim() ? `Light, the same throughout the shot: ${sentence(scene.light.trim())} ` : "";
  const lens = scene.camera && LENS[scene.camera] ? `${sentence(LENS[scene.camera])} ` : "";
  // eye line (Ridge at Dawn s3: the keyframe looked away, Wan turned her to grin into the lens)
  const eyes = scene.eyeLine?.trim() ? `Their eyes stay on ${scene.eyeLine.trim().replace(/[.\s]+$/, "")} the whole time, never on the camera. ` : "";
  return filterTriggers(`Camera: ${sentence(camera)} ${framing?.trim() ? sentence(framing.trim()) + " " : ""}${sentence(action)} ${eyes}${light}${lens}Natural, unhurried movement, realistic physics. Live-action footage.`);
}

/**
 * Where the people in a shot look (for the Wan prompt's eye line): the planned first frame's "eyes on X" /
 * "looking at X" / "gazing toward X", else the action in front of them. Undefined when the shot asks for
 * a look into the camera.
 */
export function eyeLineFor(firstFrame: string, action: string): string | undefined {
  const text = `${firstFrame}. ${action}`; // a full stop between them: the target never runs into the action
  if (/\b(looks?|looking|stares?|staring|gazes?|gazing)\s+(straight\s+|directly\s+)?(in)?to\s+(the\s+)?(camera|lens)\b/i.test(text)) return undefined;
  const m = /\b(?:eyes\s+(?:fixed\s+)?on|looking\s+(?:out\s+)?(?:at|toward|towards|over)|gazing\s+(?:out\s+)?(?:at|toward|towards|over)|gaze\s+(?:fixed\s+)?on)\s+([^,.;]{3,80})/i.exec(text);
  if (m) return m[1]!.trim();
  // no explicit target: a horizon the shot mentions, else the direction the eyes go, else the action
  if (/\bhorizon\b/i.test(text)) return "the horizon";
  if (/\b(look(?:s|ing)?|gaz(?:es|ing)|eyes)\s+(?:\w+\s+)?(up|upward|upwards|skyward)\b/i.test(text)) return "the sky above";
  return "the action in front of them";
}
