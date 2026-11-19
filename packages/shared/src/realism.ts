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

/** The default look: photographic, with real cinematography rules (not just "cinematic"). */
export const PHOTOGRAPHIC_LOOK = {
  id: "photographic",
  medium: "Candid 35mm film photograph",
  light: "one motivated key light with a contrasting cooler fill from a window or ambient source, soft natural shadows",
  framing: "off-centre framing on the rule of thirds with a slightly out-of-focus foreground element for depth",
  texture: "natural skin texture with pores and small imperfections, stray hairs, fabric creases, a lived-in place with small everyday clutter, subtle film grain",
  acting: "everyday behaviour as if filmed by a hidden camera, not looking into the lens",
} as const;

export const LENS: Record<Camera, string> = {
  wide: "35mm lens, deep but natural depth of field",
  medium: "50mm lens, shallow depth of field",
  close: "85mm lens, shallow depth of field, eyes in focus",
  over_shoulder: "50mm lens over the shoulder, shallow depth of field",
};

const sentence = (s: string) => {
  const t = s.trim().replace(/[.\s]+$/, "");
  return t ? `${t}.` : "";
};

/**
 * FLUX.2 dialect: natural-language sentences, MEDIUM FIRST (FLUX.2 has no negative prompt,
 * so "not cartoon" can backfire): medium -> subject/action -> setting -> light -> lens -> texture.
 */
export function realisticPrompt(parts: { medium?: string; subject: string; setting?: string; camera?: Camera; extra?: string[] }): string {
  const L = PHOTOGRAPHIC_LOOK;
  return filterTriggers([
    sentence(parts.medium ?? L.medium),
    sentence(parts.subject),
    parts.setting ? sentence(parts.setting) : "",
    sentence(L.light),
    parts.camera ? sentence(`${LENS[parts.camera]}, ${L.framing}`) : "",
    sentence(L.texture),
    ...(parts.extra ?? []).map(sentence),
  ].filter(Boolean).join(" "));
}

/**
 * Wan / FastWan dialect: ONE simple, physically clear motion plus a camera move, short.
 * (Video models fail on complex choreography.)
 */
export function motionPrompt(action: string, camera?: Camera): string {
  const move = camera === "close" ? "slow subtle push-in" : camera === "wide" ? "slow steady dolly" : "gentle handheld drift";
  return filterTriggers(`${sentence(action)} Natural, unhurried movement, realistic physics. Camera: ${move}. Live-action footage, natural light.`);
}
