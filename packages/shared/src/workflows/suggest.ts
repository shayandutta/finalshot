/**
 * WORKFLOWS_PLAN §5 + Phase 3: the composer SUGGESTS a preset from the user's words (a chip with a one-line reason);
 * the user confirms with one click. Never switched silently (some presets cost more). Pure, keyword-based ($0).
 */
import type { WorkflowId } from "./types";

export interface WorkflowSuggestion { id: WorkflowId; reason: string }

const RULES: { id: WorkflowId; re: RegExp; reason: string }[] = [
  // the world changes around the person: "suddenly he's in Tokyo", "transition to", "teleports", "the world changes"
  { id: "transition", re: /\b(?:suddenly|all of a sudden|in a flash|transitions? (?:in)?to|teleport(?:s|ed|ing)?|the world (?:changes|transforms|switches)|(?:snaps?|clicks?) (?:his|her|their|my) fingers?|finds? (?:him|her|them|my)self in)\b/i, reason: "the world changes around the person: a room-to-anywhere switch" },
  // a fight / stunt / chase (action motion item 7)
  { id: "action", re: /\b(?:fight(?:s|ing)? (?:scene|sequence)|fist ?fight|sword ?fight|brawl|martial arts|kung fu|karate|boxing match|stunts?|car chase|chase scene|foot chase|shoot-?out|action (?:scene|sequence|film|movie))\b/i, reason: "a fight, stunt or chase: built hit by hit" },
  // a product ad
  { id: "ad-ugc", re: /\b(?:ugc|unboxing|tiktok ad|reels? ad|instagram ad|creator ad|testimonial)\b/i, reason: "a phone-style ad for a product" },
  { id: "ad-brand", re: /\b(?:ad|advert|advertisement|commercial|brand film|product (?:film|video|launch)|packshot)\b/i, reason: "an ad for a product or brand" },
  // a vertical feed clip
  { id: "social", re: /\b(?:tiktok|reels?|shorts|vertical (?:video|clip)|for (?:my )?(?:feed|instagram))\b/i, reason: "a vertical clip for a social feed" },
];

/**
 * The preset the words point to, if any (first rule wins: a world switch beats an ad, a UGC ad beats a brand ad).
 * `available`: the presets that exist (an unregistered id is never suggested). Undefined = no suggestion.
 */
export function suggestWorkflow(text: string, available: readonly WorkflowId[]): WorkflowSuggestion | undefined {
  for (const r of RULES) if (available.includes(r.id) && r.re.test(text)) return { id: r.id, reason: r.reason };
  return undefined;
}
