/**
 * Pipeline parity P1/P3 (docs/PIPELINE_PARITY_PLAN.md): a SHORT keyframe prompt for large image models (Gemini
 * image). The look comes from a fixed preset (Higgsfield method: camera, stock, lens as settings, not adjective piles);
 * the shot is who + doing what + where + light + lens; reference images are named "Image N" (ViMax).
 */
export const LOOK_PRESETS = {
  /** soft overcast / winter daylight */
  "35mm-daylight": "Shot on 35mm Kodak Vision3 250D film, soft natural daylight, true muted colours, visible fine film grain, real skin texture with pores, no retouching",
  /** warm low sun, handheld */
  "golden-handheld": "Shot handheld on 35mm Kodak Vision3 250D film at golden hour, warm low sun, gentle lens flare, natural film grain, real skin texture, no retouching",
  /** night, practical light */
  "night-sodium": "Shot on 35mm Kodak Vision3 500T film at night, lit only by street lamps and windows, deep shadows, visible grain, real skin texture, no retouching",
  /** cool, desaturated drama */
  "cool-drama": "Shot on 35mm film with a cool desaturated grade, soft contrast, natural film grain, real skin texture, no retouching",
  // Ad looks (M1b/M1c study, Shayan's blind ratings 2026-11-24, docs/M1B_RESULTS.md). Avoid on ads: hard on-camera
  // flash (3, "looks a little unreal"), flawless retouched skin (4, "detail missing"), golden backlight (4).
  /** social ad 9:16: real phone footage (baseline scored 5) */
  "ugc-phone": "Shot on a phone, like a real person's social video frame: slightly imperfect framing, phone-lens look, soft window daylight, neutral slightly muted natural colours, visible skin texture and pores, a few flyaway hairs, faint natural grain",
  /** brand hero: flat overcast daylight (5) */
  "brand-overcast": "Cinematic brand film frame, flat overcast daylight, soft and even, true natural colours, real contrast, fine film grain, real skin texture, no retouching",
  /** brand hero: teal-and-orange grade (5) */
  "brand-teal-orange": "Cinematic brand film frame, teal-and-orange blockbuster colour grade, motivated light with real contrast, fine film grain, real skin texture, no retouching",
  /** brand hero: practical low-key dusk light (5) */
  "brand-practical-dusk": "Cinematic brand film frame at dusk, low-key practical light from lamps in the scene and the sky's last blue, real contrast, fine film grain, real skin texture, no retouching",
} as const;
export type LookPreset = keyof typeof LOOK_PRESETS;

/**
 * M1c (Shayan 2026-11-24): on the brand hero the baseline face read as "ai face"; this sentence fixed it at 2K (4 -> 5),
 * 4K added nothing. Every frame with people gets it; wide framings get the small-in-frame clause (the face was the
 * part that lost detail). No invented props (they would break continuity between shots).
 */
export const CHARACTER_DETAIL = "Character detail: real skin with pores, fine lines and slight unevenness; natural eyebrows with individual hairs; clear catchlights in the eyes; individual strands of hair; visible fabric weave, seams and creases on the clothes";
const WIDE_DETAIL = "Faces stay sharp and fully detailed even when small in the frame; nothing about the people is smoothed or blurred";
/** Seen from behind: no face words (catchlights, eyebrows would pull the face round to the camera). */
const AWAY_DETAIL = "Character detail: individual strands of hair; visible fabric weave, seams and creases on the clothes; real texture on the skin of the hands and neck";
export function characterDetailLine(size?: string | null, facing?: string | null): string {
  if (facing === "away") return AWAY_DETAIL;
  return size === "extreme_wide" || size === "wide" || size === "medium_wide" ? `${CHARACTER_DETAIL}. ${WIDE_DETAIL}` : CHARACTER_DETAIL;
}

export interface ShortShot {
  /** e.g. "Medium tracking shot from the side, camera at waist height" */
  framing: string;
  lensMm: number;
  /** "Shallow depth of field" etc. (optional) */
  focus?: string;
  /** the person: short, visual (identity comes from the reference image) */
  who?: string;
  action: string;
  place: string;
  light?: string;
  /** what each reference image is for, in send order: "the woman: keep her face, hair and coat exactly" */
  refs?: string[];
  look?: LookPreset;
}

export const SHORT_PROMPT_MAX = 900;

export function shortKeyframePrompt(s: ShortShot): string {
  const refLines = (s.refs ?? []).map((r, i) => `Image ${i + 1}: ${r}.`);
  const look = LOOK_PRESETS[s.look ?? "35mm-daylight"];
  const parts = [
    ...refLines,
    `A still frame from a feature film. ${s.framing}, ${s.lensMm}mm lens${s.focus ? `, ${s.focus}` : ""}.`,
    `${s.who ? `${s.who} ` : ""}${s.action}`.trim().replace(/\.?$/, "."),
    s.place.replace(/\.?$/, "."),
    s.light ? s.light.replace(/\.?$/, ".") : "",
    `${look}.`,
  ].filter(Boolean);
  return parts.join(" ").replace(/\s+/g, " ").trim();
}
