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
} as const;
export type LookPreset = keyof typeof LOOK_PRESETS;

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
