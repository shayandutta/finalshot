import { z } from "zod";
import { SurrealListSchema } from "./world";

/**
 * Part 1 Creative Director: before the screenwriter, the idea becomes 3 concepts; a judge scores them and the best
 * total is pre-selected; the user picks one ("Use this one") or regenerates. The chosen concept is a set of
 * constraints the story, script and shot-list prompts are held to (Script mode: an optional layer that never
 * rewrites the user's script).
 */
export const CONCEPT_DEVICES = ["acceleration", "loop", "reversal", "cross_cut", "one_take_illusion", "scale_shift"] as const;
export type ConceptDevice = (typeof CONCEPT_DEVICES)[number];

export const ConceptSchema = z.object({
  title: z.string().min(1).max(80),
  logline: z.string().min(10).max(300),
  // one strange, clear rule the film's world runs on
  worldRule: z.string().min(5).max(300),
  device: z.enum(CONCEPT_DEVICES),
  motif: z.string().min(3).max(200), // the visual motif that recurs
  anchorObject: z.string().min(2).max(120), // the object the motif lives in
  transitionLanguage: z.string().min(5).max(300), // how cuts happen THROUGH the rule
  sound: z.string().min(3).max(240), // pulse / ticking / a silence beat
  payoff: z.string().min(5).max(300), // the ending that reframes the opening
  // E (batch 2): the impossible elements the world rule shows (element, behaviour, scale); [] / absent for a grounded film
  surreal: SurrealListSchema.optional(),
});
export type Concept = z.infer<typeof ConceptSchema>;

export const CONCEPT_COUNT = 3;
export const ConceptSetSchema = z.object({ concepts: z.array(ConceptSchema).min(CONCEPT_COUNT).max(CONCEPT_COUNT) });

const score = z.number().int().min(1).max(10);
export const ConceptScoreSchema = z.object({
  index: z.number().int().min(0).max(CONCEPT_COUNT - 1),
  surprise: score,
  clarity: score,
  emotionalTurn: score,
  feasibility: score, // for our engine: wide shots, small subjects, exactly one close-up, clips of at most 5 s
  note: z.string().min(1).max(300),
});
export type ConceptScore = z.infer<typeof ConceptScoreSchema> & { total?: number };
export const ConceptJudgeSchema = z.object({ scores: z.array(ConceptScoreSchema).min(CONCEPT_COUNT).max(CONCEPT_COUNT) });

/** The judge scored every concept exactly once. */
export function checkConceptScores(scores: { index: number }[], count = CONCEPT_COUNT): string[] {
  const seen = new Set(scores.map((s) => s.index));
  const missing = Array.from({ length: count }, (_, i) => i).filter((i) => !seen.has(i));
  return missing.length || scores.length !== count ? [`score every concept exactly once (indices 0 to ${count - 1}; missing: ${missing.join(", ") || "none"}, got ${scores.length})`] : [];
}

/** Two concepts the same in logline or world rule are not 3 choices. */
export function checkConcepts(concepts: Concept[]): string[] {
  const norm = (t: string) => t.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  const out: string[] = [];
  for (let i = 0; i < concepts.length; i++) for (let j = i + 1; j < concepts.length; j++) {
    if (norm(concepts[i]!.logline) === norm(concepts[j]!.logline) || norm(concepts[i]!.worldRule) === norm(concepts[j]!.worldRule)) out.push(`concepts ${i + 1} and ${j + 1} are the same idea: make all 3 clearly different`);
  }
  return out;
}

export const conceptTotal = (s: Pick<ConceptScore, "surprise" | "clarity" | "emotionalTurn" | "feasibility">) => s.surprise + s.clarity + s.emotionalTurn + s.feasibility;

/** The pre-selected concept: the best total; a tie goes to the more feasible one, then the earlier one. */
export function pickConcept(scores: ConceptScore[]): number {
  let best = -1, bestTotal = -1, bestFeas = -1;
  for (const s of [...scores].sort((a, b) => a.index - b.index)) {
    const t = conceptTotal(s);
    if (t > bestTotal || (t === bestTotal && s.feasibility > bestFeas)) { best = s.index; bestTotal = t; bestFeas = s.feasibility; }
  }
  return Math.max(0, best);
}

const DEVICE_TEXT: Record<ConceptDevice, string> = {
  acceleration: "acceleration (each repetition comes faster and shorter than the one before)",
  loop: "loop (the film returns to its opening image, changed)",
  reversal: "reversal (the last beat flips what the first beat meant)",
  cross_cut: "cross-cut (two places or times alternate and rhyme)",
  one_take_illusion: "one-take illusion (cuts hidden in the motion or the anchor object)",
  scale_shift: "scale shift (the same shape seen tiny, then huge, or the reverse)",
};
export const deviceText = (d: ConceptDevice) => DEVICE_TEXT[d];

/**
 * The chosen concept as constraints for the screenwriter and the planner. Script mode: a layer only (motif,
 * transitions, sound, payoff framing), never a reason to change the user's words, places or order.
 */
export function conceptBrief(c: Concept, mode: "idea" | "script" = "idea"): string {
  return [
    mode === "script"
      ? "The user picked this concept as an OPTIONAL LAYER on top of their own script. Never change the script's words, scenes, places or order for it; use it only for where the motif and anchor object appear, how the cuts are made, the sound and how the last shot frames the payoff."
      : "The user picked this concept. Hold the film to it: every item below is a constraint, not a suggestion.",
    `Title idea: ${c.title}`,
    `Logline: ${c.logline}`,
    `World rule (one strange, clear rule; show it, never explain it): ${c.worldRule}`,
    `Device: ${deviceText(c.device)}`,
    `Visual motif: ${c.motif}; anchor object: ${c.anchorObject} (it appears in the opening and the final shot)`,
    `Transition language (cuts happen THROUGH the rule): ${c.transitionLanguage}`,
    `Sound idea: ${c.sound}`,
    `Payoff (reframes the opening): ${c.payoff}`,
    ...(c.surreal?.length ? [`Surreal elements (declare each in "spec.surreal" of every shot that shows it, with its behaviour and scale): ${c.surreal.map((x) => `${x.element}, ${x.behaviour}${x.scale ? `, ${x.scale}` : ""}`).join("; ")}`] : []),
  ].join("\n");
}

/** What a concepts card in the thread holds (one per generated set; a regenerate supersedes the older card). */
export interface ConceptOffer {
  concepts: Concept[];
  scores: ConceptScore[];
  selected: number; // pre-selected by the judge
  chosen?: number; // the user's pick ("Use this one")
  skipped?: true; // the user planned without a concept (Script mode's layer is never forced)
  mode: "idea" | "script";
}

/**
 * E (batch 2): a concept with surreal elements needs shots that declare them (spec.surreal): the prompts compile them
 * with physics wording and the judge allows only declared ones. Planner repair. Pure.
 */
export function checkSurreal(list: { shots: { id: string; spec?: { surreal?: unknown[] } }[] }, concept?: Pick<Concept, "surreal">): string[] {
  const want = concept?.surreal ?? [];
  if (!want.length || list.shots.some((s) => s.spec?.surreal?.length)) return [];
  return [`the concept's world rule has surreal elements (${want.map((x) => x.element).join(", ")}), but no shot declares them: add "spec.surreal": [{"element", "behaviour", "scale"}] to every shot that shows one`];
}
