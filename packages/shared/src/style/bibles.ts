/**
 * Style bibles (docs/ADS_GAP_ANALYSIS.md checkpoint 7 / §4 item 9): a director-level look the whole film obeys, beyond a
 * grade: how shots are framed, the palette, the lens package, which camera moves are allowed, how people act, the
 * default frame and a grade hint. Typed data + pure helpers only; nothing here calls a model.
 *
 * Rule: a bible never names a real director, film or brand (the words describe the craft, not a person's style);
 * style.test.ts scans every string for that.
 *
 * Wiring: the composer stores the pick on the session (ChatMessage.styleBible). The planner block and the per-shot
 * prompt lines (prompts.ts) are standalone: the planner stream wires them into the shot-list / keyframe / video prompts.
 */
import type { Aspect } from "../agent";

export const STYLE_BIBLE_IDS = ["symmetric-pastel", "natural-commercial", "teal-orange-blockbuster", "gritty-handheld"] as const;
export type StyleBibleId = (typeof STYLE_BIBLE_IDS)[number];
export const isStyleBibleId = (v: unknown): v is StyleBibleId => typeof v === "string" && (STYLE_BIBLE_IDS as readonly string[]).includes(v);

/** How subjects sit in the frame. */
export type FramingRule = "centred" | "symmetric" | "rule-of-thirds";
/** How people perform. */
export type ActingRegister = "deadpan" | "naturalistic" | "heightened";

export interface StyleBible {
  id: StyleBibleId;
  /** picker name */
  label: string;
  /** one line for the picker tooltip */
  blurb: string;
  /** the framing rule every shot follows (first = the main rule) */
  framing: FramingRule[];
  /** concrete framing instructions (composition words for image and planner prompts) */
  framingNotes: string[];
  /** palette words: the colours the set, wardrobe and light are built from */
  palette: string[];
  /** colours / looks to keep out of the frame */
  avoidColours: string[];
  /** the lens package: focal lengths in mm (35mm-equivalent) and how they are used */
  lens: { mm: number[]; notes: string };
  /** camera move rules: what the camera may do, and what it never does */
  moves: { allowed: string[]; never: string[]; rule: string };
  acting: { register: ActingRegister; notes: string };
  /** the frame this style is shot for (the composer suggests it; the user can still change it) */
  defaultAspect: Aspect;
  /** a grade hint for the finisher / keyframe look (words, not a LUT) */
  grade: string;
}

const BIBLES: Record<StyleBibleId, StyleBible> = {
  "symmetric-pastel": {
    id: "symmetric-pastel",
    label: "Symmetric pastel",
    blurb: "Storybook symmetry: centred, flat pastel sets, deadpan acting, 4:3",
    framing: ["symmetric", "centred"],
    framingNotes: [
      "one-point perspective, the camera square to the back wall, the subject dead centre",
      "the frame mirrored left to right: matching props, doors and signs on both sides",
      "flat, layered staging parallel to the lens; people face the camera or stand in exact profile",
    ],
    palette: ["dusty pink", "mint green", "pale yellow", "powder blue", "cream", "burgundy accents"],
    avoidColours: ["neon", "teal and orange grading", "desaturated grey"],
    lens: { mm: [27, 40], notes: "wide-normal lenses, deep focus: everything from foreground to back wall sharp; no shallow-focus bokeh" },
    moves: {
      allowed: ["locked_off", "dolly_in", "track_beside", "whip_pan"],
      never: ["handheld", "dutch angle", "orbit"],
      rule: "mostly locked-off tableaux; moves are straight lines only (a dolly in or a lateral track parallel to the set), a whip pan between two symmetric frames",
    },
    acting: { register: "deadpan", notes: "deadpan: still faces, precise small gestures, lines delivered flat, comic timing from pauses, never mugging" },
    defaultAspect: "4:3",
    grade: "soft even light, lifted warm pastels, gentle contrast, clean whites, no crushed blacks",
  },
  "natural-commercial": {
    id: "natural-commercial",
    label: "Natural commercial",
    blurb: "Real daylight, real homes, naturalistic acting: today's ad look, 16:9",
    framing: ["rule-of-thirds"],
    framingNotes: [
      "subjects on the thirds with lead room in the direction they look or move",
      "real lived-in locations shot from human eye height, foreground objects for depth",
    ],
    palette: ["natural skin tones", "warm whites", "soft wood", "sage", "denim blue"],
    avoidColours: ["heavy teal and orange", "neon", "monochrome"],
    lens: { mm: [35, 50, 85], notes: "35mm for rooms, 50mm for people, 85mm for close-ups; moderate shallow focus" },
    moves: {
      allowed: ["handheld", "push_in", "track_beside", "locked_off"],
      never: ["crash zoom", "dutch angle", "drone fly-through indoors"],
      rule: "gentle motivated moves: a light handheld drift or a slow push in, following the action",
    },
    acting: { register: "naturalistic", notes: "naturalistic: small real reactions, people busy with their task, glances not poses, nobody looks into the lens" },
    defaultAspect: "16:9",
    grade: "true-to-life colour, soft daylight from windows, mild contrast, clean skin",
  },
  "teal-orange-blockbuster": {
    id: "teal-orange-blockbuster",
    label: "Teal & orange blockbuster",
    blurb: "Big-screen scope: low heroic angles, complementary grade, sweeping moves, 2.39:1",
    framing: ["rule-of-thirds", "centred"],
    framingNotes: [
      "wide scope compositions with the horizon low, the hero on a third, big negative space",
      "low camera angles looking up at the hero; the hero shot centred",
      "strong silhouettes against bright backgrounds",
    ],
    palette: ["teal shadows", "orange skin tones", "warm highlights", "steel blue", "amber"],
    avoidColours: ["pastels", "flat grey"],
    lens: { mm: [24, 40, 75], notes: "anamorphic-style wides with oval bokeh and gentle horizontal flares; long lenses for close-ups" },
    moves: {
      allowed: ["crane_up", "orbit", "push_in", "track_beside", "drone"],
      never: ["shaky handheld", "static wide with nothing moving"],
      rule: "big smooth motivated moves: a slow push in on the hero, a crane up to reveal, a half orbit on the payoff",
    },
    acting: { register: "heightened", notes: "heightened: purposeful, heroic body language, intense looks, decisive actions" },
    defaultAspect: "2.39:1",
    grade: "complementary teal-and-orange split: cool teal shadows, warm orange skin and highlights, high contrast, rich blacks",
  },
  "gritty-handheld": {
    id: "gritty-handheld",
    label: "Gritty handheld",
    blurb: "Observational docu-drama: handheld, available light, raw texture, 16:9",
    framing: ["rule-of-thirds"],
    framingNotes: [
      "loose, imperfect observational framing: shot through doorways and over shoulders, heads sometimes cut by the frame edge",
      "the camera at the subject's level, close to the action, foreground partly blocking the view",
    ],
    palette: ["sodium orange", "dirty green", "concrete grey", "nicotine yellow", "faded denim"],
    avoidColours: ["pastels", "glossy saturated colour"],
    lens: { mm: [28, 35], notes: "wide-normal lenses close to the subject; focus sometimes searching" },
    moves: {
      allowed: ["handheld", "track_beside", "whip_pan"],
      never: ["crane", "drone", "perfectly smooth gimbal glides", "symmetrical tableaux"],
      rule: "handheld throughout: breathing, reacting, a quick reframe when something happens, following people",
    },
    acting: { register: "naturalistic", notes: "raw and naturalistic: overlapping, unpolished, people not performing for the camera" },
    defaultAspect: "16:9",
    grade: "desaturated, crushed shadows, gritty texture, mixed practical light, slight green-yellow cast",
  },
};

export function getStyleBible(id: StyleBibleId): StyleBible {
  return BIBLES[id];
}
export function listStyleBibles(): StyleBible[] {
  return STYLE_BIBLE_IDS.map((id) => BIBLES[id]);
}
