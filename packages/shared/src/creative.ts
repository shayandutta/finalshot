import { z } from "zod";
import { workflowFor, type WorkflowSelection } from "./workflows/index";

/**
 * Creative director step (docs/ADS_GAP_ANALYSIS.md gap #1): before any shot exists, an ad gets a creative idea and a
 * script: premise -> beats -> dialogue lines -> tagline + call to action, built on one ad formula. The writer offers 2-3
 * candidates on different formulas and scores each against a fixed rubric; code adds the scores up and keeps the best
 * (ties: the first). The chosen creative is stored on the plan (ShotList.creative) and fed to the shot-list prompt as a
 * <CREATIVE> block. Pure; the prompt lives in packages/llm/src/prompts/creative.ts.
 */

/** The ad formulas the writer may build on (the reference ads: B/C comedic reversal, A visual metaphor). */
export const AD_FORMULAS = ["problem_agitation_solution", "comedic_reversal", "visual_metaphor", "testimonial"] as const;
export type AdFormula = (typeof AD_FORMULAS)[number];
export const AD_FORMULA_TEXT: Record<AdFormula, string> = {
  problem_agitation_solution: "problem / agitation / solution: show a real everyday problem, make it worse for a beat, then the product solves it",
  comedic_reversal: "comedic reversal: set up a normal situation played straight (deadpan), then flip it with an absurd, specific twist the product explains",
  visual_metaphor: "visual metaphor: one striking image stands for the product's benefit (burnt-out hours become wings), carried through the whole ad",
  testimonial: "testimonial: a real-looking person tells their own short story about the product, in their own place, with a proof moment",
};

export const CREATIVE_BEAT_KINDS = ["hook", "setup", "turn", "payoff", "cta"] as const;
/** The rubric the writer scores each candidate on (1-5 each; total out of 25). */
export const CREATIVE_RUBRIC = ["hook", "clarity", "brandFit", "memorability", "feasibility"] as const;
const score = z.number().int().min(1).max(5);

export const CreativeCandidateSchema = z.object({
  formula: z.enum(AD_FORMULAS),
  premise: z.string().min(1).max(400), // one or two sentences: the idea, with its joke or image
  beats: z.array(z.object({ kind: z.enum(CREATIVE_BEAT_KINDS), text: z.string().min(1).max(300) })).min(3).max(6),
  // what people say on screen (or the voice-over), word for word; [] for a silent ad
  lines: z.array(z.object({ speaker: z.string().min(1).max(60), text: z.string().min(1).max(160), beat: z.number().int().min(1).max(6).optional() })).max(6).default([]),
  tagline: z.string().min(1).max(60),
  cta: z.string().min(1).max(60),
  scores: z.object({ hook: score, clarity: score, brandFit: score, memorability: score, feasibility: score }),
  why: z.string().max(300).optional(), // the writer's one-line reason for the scores
});
export type CreativeCandidate = z.infer<typeof CreativeCandidateSchema>;

/** The writer's reply: 2 or 3 scored candidates on different formulas. */
export const CreativeOfferSchema = z.object({ candidates: z.array(CreativeCandidateSchema).min(2).max(3) });
export type CreativeOffer = z.infer<typeof CreativeOfferSchema>;

/** The chosen creative as stored on the plan (set by code, never by the shot-list LLM). */
export const CreativeSchema = CreativeCandidateSchema.extend({
  total: z.number().int().min(5).max(25),
  alternatives: z.array(z.object({ formula: z.enum(AD_FORMULAS), premise: z.string().max(400), total: z.number().int() })).max(2).default([]),
});
export type Creative = z.infer<typeof CreativeSchema>;

export const creativeTotal = (c: Pick<CreativeCandidate, "scores">) => CREATIVE_RUBRIC.reduce((t, k) => t + c.scores[k], 0);

/** The best-scored candidate (ties: the first), with the others kept as alternatives. Pure. */
export function pickCreative(offer: CreativeOffer): Creative {
  const totals = offer.candidates.map(creativeTotal);
  const best = totals.indexOf(Math.max(...totals));
  const chosen = offer.candidates[best]!;
  return { ...chosen, total: totals[best]!, alternatives: offer.candidates.flatMap((c, i) => (i === best ? [] : [{ formula: c.formula, premise: c.premise, total: totals[i]! }])) };
}

/** Words a person can say in about this many seconds (TUNING: ~2.5 words per second of on-screen speech). */
export const WORDS_PER_SEC = 2.5;
const words = (t: string) => t.trim().split(/\s+/).filter(Boolean).length;

/**
 * Checks on the writer's reply (its repair loop): different formulas, a hook first and a payoff or CTA last, lines that
 * fit the film (all lines speakable in at most half its length; no line over 8 s), a short tagline and CTA. Pure.
 */
export function checkCreativeOffer(offer: CreativeOffer, o: { durationSec: number }): string[] {
  const errors: string[] = [];
  const f = offer.candidates.map((c) => c.formula);
  if (new Set(f).size !== f.length) errors.push(`every candidate uses a DIFFERENT formula (got ${f.join(", ")})`);
  for (const [i, c] of offer.candidates.entries()) {
    const n = `candidate ${i + 1}`;
    if (c.beats[0]!.kind !== "hook") errors.push(`${n}: the first beat is the "hook" (what grabs us in the first 2-3 seconds)`);
    const last = c.beats[c.beats.length - 1]!.kind;
    if (last !== "payoff" && last !== "cta") errors.push(`${n}: the last beat is the "payoff" or the "cta"`);
    const spoken = c.lines.reduce((t, l) => t + words(l.text), 0);
    const maxWords = Math.floor((o.durationSec / 2) * WORDS_PER_SEC);
    if (spoken > maxWords) errors.push(`${n}: the dialogue is ${spoken} words; at most ${maxWords} for a ${o.durationSec} s ad (people speak about ${WORDS_PER_SEC} words a second and the film needs room for action): cut lines`);
    for (const l of c.lines) if (words(l.text) > 8 * WORDS_PER_SEC) errors.push(`${n}: the line "${l.text.slice(0, 40)}..." is too long to say in one shot (at most ${8 * WORDS_PER_SEC} words)`);
    for (const l of c.lines) if (l.beat !== undefined && l.beat > c.beats.length) errors.push(`${n}: the line "${l.text.slice(0, 40)}..." names beat ${l.beat}, but there are ${c.beats.length} beats`);
    if (words(c.tagline) > 8) errors.push(`${n}: the tagline has ${words(c.tagline)} words; at most 8`);
    if (words(c.cta) > 6) errors.push(`${n}: the call to action has ${words(c.cta)} words; at most 6 ("Try it today")`);
  }
  return errors;
}

/** The step runs for the ad presets, and for any preset when the user asks (creative: true); creative: false = off. */
export function creativeOn(sel: (WorkflowSelection & { creative?: boolean }) | null | undefined): boolean {
  if (sel?.creative === false) return false;
  if (sel?.creative === true) return true;
  const id = workflowFor(sel);
  return id === "ad-ugc" || id === "ad-brand";
}

/** The creative as the shot-list prompt's <CREATIVE> block text (and the screenwriter's). Pure. */
export function creativeBrief(c: Pick<Creative, "formula" | "premise" | "beats" | "lines" | "tagline" | "cta">): string {
  return [
    `Formula: ${AD_FORMULA_TEXT[c.formula]}.`,
    `Premise: ${c.premise}`,
    "Beats, in order:",
    ...c.beats.map((b, i) => `${i + 1}. ${b.kind}: ${b.text}`),
    ...(c.lines.length ? ["Dialogue, word for word (who says it, in which beat):", ...c.lines.map((l) => `- ${l.speaker}${l.beat ? ` (beat ${l.beat})` : ""}: "${l.text}"`)] : ["No dialogue: the ad tells it in pictures."]),
    `Tagline: "${c.tagline}"`,
    `Call to action: "${c.cta}"`,
  ].join("\n");
}
