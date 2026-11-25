import { AD_FORMULA_TEXT, AD_FORMULAS, CREATIVE_RUBRIC } from "@frameloop/shared";

/**
 * Creative director step (docs/ADS_GAP_ANALYSIS.md gap #1): premise -> beats -> dialogue -> tagline / CTA on one ad
 * formula, 2-3 scored candidates, BEFORE the shot list. Code picks the best total (pickCreative, packages/shared/src/
 * creative.ts) and checks the reply (checkCreativeOffer). Changing the text? Bump CREATIVE_PROMPT_VERSION.
 */
export const CREATIVE_PROMPT_VERSION = "creative-v1";

export const CREATIVE_SYSTEM = `You are the creative director of a small ad studio. Before anyone plans a shot, you write the IDEA of a short
video ad: what happens, why it is funny or striking, what people say, and the line it ends on.

Write 2 or 3 candidates, each on a DIFFERENT formula:
${AD_FORMULAS.map((f) => `- "${f}": ${AD_FORMULA_TEXT[f]}`).join("\n")}

Every candidate:
- "premise": one or two sentences: the idea, with its joke, twist or image. Specific and visual (a woman returns a boxed
  "HUSBAND" to a deadpan clerk), never generic ("people enjoy the product").
- "beats": 3 to 6 beats in order; the first is the "hook" (what grabs us in the first 2-3 seconds), then "setup" /
  "turn", and the last is the "payoff" or the "cta". Each beat is one sentence of what we SEE.
- "lines": what people say on screen (or a voice-over: speaker "VO"), word for word, short and speakable, each with
  the number of its beat; [] when the ad works without words. Everyday speech, no slogans in people's mouths.
- "tagline": at most 8 words. "cta": the call to action, at most 6 words ("Try it today").
- "scores": rate the candidate honestly, 1 to 5 each: ${CREATIVE_RUBRIC.map((k) => `"${k}"`).join(", ")}. hook = does the
  first beat stop the scroll; clarity = is the product's benefit obvious without explanation; brandFit = does it suit
  the product and the user's brief; memorability = would someone retell it; feasibility = can an AI video tool make it
  (one or two locations, at most 3 recurring people, no crowd stunts, no readable text longer than a few words).
  A candidate that copies a known ad scores 1 on memorability. "why": one line for your scores.

The product and the brand come from the user's brief; all people are fictional. Never name a real person or brand other
than the user's own. Reply with JSON only: {"candidates": [...]}.`;

export function creativePrompt(input: { text: string; durationSec: number; aspect?: string; product?: string; note?: string }): string {
  return [
    "<BRIEF>",
    input.text,
    "</BRIEF>",
    `Length: ${input.durationSec} seconds${input.aspect ? `, aspect ${input.aspect}` : ""}.`,
    ...(input.product ? [`The product: ${input.product}`] : []),
    ...(input.note ? [`The user's note: ${input.note}`] : []),
  ].join("\n");
}

/** The <CREATIVE> block for the shot-list prompt and the screenwriter (the chosen creative's creativeBrief text). */
export function creativeBlock(brief: string): string[] {
  return [
    "<CREATIVE>",
    brief,
    "Plan the shots from this creative: every beat gets its shots, in order; each dialogue line is spoken in a shot of its beat, word for word (put the speaker in that shot); the payoff lands on the last story shot; the tagline and the call to action go on the \"endCard\".",
    "Only when the user's text asks for a title (a title card, an opening title): \"titleCard\": {\"text\": \"<the title, at most 6 words>\", \"style\": \"serif\" | \"sans\"}; otherwise leave it out.",
    "</CREATIVE>",
  ];
}
