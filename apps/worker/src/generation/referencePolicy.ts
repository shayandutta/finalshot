/**
 * Pure rules for gated images (no DB, no provider): how many attempts each node type gets, what happens when
 * every attempt fails its check, and which parent images a node may use. Desert Sunset (2026-11-22): a
 * two-headed animal reference passed and was copied into the shots, so references now get 3 attempts like the
 * place plates, and a reference that fails all 3 FAILS: no keyframe ever uses it.
 */

/** Attempts per gated node type: references and place plates 3, keyframes 2 (+1 only for a gaze retry). */
export const GATE_TRIES = { shot_keyframe: 2, character_sheet: 3, location_ref: 3 } as const;
export const gateTries = (type: string): number => (GATE_TRIES as Record<string, number>)[type] ?? 1;

/**
 * Every attempt failed its check. A place plate keeps its best attempt, flagged (a scene's place image is never
 * skipped; keyframes may also go on text-only without it). Anything else fails: a failed reference is never
 * used, and a failed keyframe never reaches video.
 */
export function whenAllTriesFail(type: string): "keep_best_flagged" | "fail" {
  return type === "location_ref" ? "keep_best_flagged" : "fail";
}

/** After two failed checks: does this node type get a third attempt? */
export const thirdTry = (type: string, ok: boolean): boolean => !ok && gateTries(type) >= 3;

export interface ParentLike { id: string; type: string; status: string }
const IN_FLIGHT = new Set(["queued", "running", "waiting_quota"]);

/**
 * Which parents a node may use, given their status. A keyframe whose place image failed goes on without it (the
 * prompt still describes the place). Any other failed parent, a failed REFERENCE above all, blocks the node: it
 * is never used. A parent still generating means wait.
 */
export function parentState<P extends ParentLike>(nodeType: string, parents: P[]): { use: P[]; dropped: P[]; waiting: P[]; blocked?: P } {
  const dropped = nodeType === "shot_keyframe" ? parents.filter((p) => p.type === "location_ref" && p.status === "failed") : [];
  const use = parents.filter((p) => !dropped.includes(p));
  const pending = use.filter((p) => p.status !== "succeeded");
  const blocked = pending.find((p) => !IN_FLIGHT.has(p.status));
  return { use, dropped, waiting: pending.filter((p) => IN_FLIGHT.has(p.status)), ...(blocked ? { blocked } : {}) };
}

/** The extra prompt words for a reference's retry: one whole subject, its natural anatomy (an animal in side profile). */
export function referenceRetryLine(params: { kind?: string }): string {
  const kind = params.kind ?? "person";
  if (kind === "person") return " One whole person with one head, two arms and two legs, alone on a plain backdrop.";
  if (kind === "animal") return " One whole animal with one head, one body and its natural number of legs, standing in full side profile, alone on a plain backdrop.";
  return ` One single ${kind}, whole, shown once, alone on a plain backdrop.`;
}

/**
 * Part 2 item 4 (Red Umbrella, 2026-11-23): the object references NOT to send with a keyframe: a hero object whose
 * start state in this shot differs from the state its reference shows (spec.objectStates, matched by plan id). Pure.
 */
export function stateConflictRefs<P extends { type: string; planKey?: string | null; params: unknown }>(spec: { objectStates?: { id: string }[] } | undefined, refs: P[]): P[] {
  const ids = new Set((spec?.objectStates ?? []).map((o) => o.id));
  if (!ids.size) return [];
  return refs.filter((p) => p.type === "character_sheet" && ((p.params as { kind?: string }).kind ?? "person") !== "person" && !!p.planKey && ids.has(p.planKey));
}
