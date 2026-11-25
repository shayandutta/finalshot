import { CREATIVE_SYSTEM, creativePrompt, type LlmClient } from "@frameloop/llm";
import { checkCreativeOffer, CreativeOfferSchema, pickCreative, type Creative } from "@frameloop/shared";

/**
 * Ads gap #1: the creative director step, run before the story / shot list for the ad presets (and when asked). One
 * text call (purpose "creative": 2-3 scored candidates, repaired against checkCreativeOffer), then code keeps the best
 * total. Never fatal: a failed call returns undefined and the planner works from the brief alone (as before).
 */
export async function directCreative(llm: Pick<LlmClient, "structured">, input: { text: string; durationSec: number; aspect?: string; product?: string; note?: string; projectId?: string }): Promise<Creative | undefined> {
  try {
    const r = await llm.structured(CreativeOfferSchema, {
      purpose: "creative",
      system: CREATIVE_SYSTEM,
      prompt: creativePrompt(input),
      ...(input.projectId ? { projectId: input.projectId } : {}),
      check: (o) => checkCreativeOffer(o, { durationSec: input.durationSec }),
      maxRepairs: 2,
    });
    return pickCreative(r.value);
  } catch {
    return undefined;
  }
}

/** The step's card note: the chosen formula and its score, against the alternatives. */
export function creativeNote(c: Creative | undefined): string {
  if (!c) return "no creative (the writer failed): planning from the brief";
  const alt = c.alternatives.map((a) => `${a.formula.replace(/_/g, " ")} ${a.total}/25`).join(", ");
  return `${c.formula.replace(/_/g, " ")} · ${c.total}/25${alt ? ` (vs ${alt})` : ""} · "${c.tagline}"`;
}
