/**
 * Gap #8 (docs/GAPS_1126_PLAN.md): the set-continuity check in the keyframe gate. A shot keyframe is compared with the
 * earlier APPROVED keyframes of the same set (same place, same blocking scene; at most the nearest and the place's
 * first one) for what must stay the same (packages/shared/src/setContinuity.ts decides what to check from the plan and
 * what a reply means). One blind judge call (setcontinuity-v1, purpose "continuity": the free judge chain with its
 * fallback and cache). Only where an earlier keyframe of the set exists and there is something to check.
 * Problems redraw like the other gate problems: hard for a planned prop or sign gone / changed, soft for drift.
 * A quota error passes through (the gate turns it into JudgeQuotaError: the keyframe waits); a malformed reply after
 * the repairs is a warning, not a check. Cost: one Flash judge call per such keyframe try (NOT MEASURED).
 */
import { LlmOutputError, SET_CONTINUITY_SYSTEM, SET_CONTINUITY_VERSION, setContinuityPrompt, type LlmClient } from "@frameloop/llm";
import { blockingFor, checkSetContinuityReply, sameSet, SET_MAX_EARLIER, SetContinuityReplySchema, setContinuityItems, setContinuityProblems, surrealText, type Blocking, type ResolvedSpec, type SetContinuityReply, type SetItem, type SetShot } from "@frameloop/shared";
import type { Node } from "@frameloop/db";
import type { Deps } from "../deps";

export type SetContinuityResult = {
  version: typeof SET_CONTINUITY_VERSION;
  problems: string[];
  warnings: string[];
  /** the shots compared with (plan ids) and the items asked about */
  against: string[];
  items: SetItem[];
  reply?: SetContinuityReply;
  model?: string;
  /** Leftovers L1: earlier shots of the set compared through their CANDIDATE image (same batch, not approved yet) */
  candidates?: string[];
};

/** One blind judge call and the code's decision. Quota errors pass through; a malformed reply = a warning. */
export async function checkSetContinuity(llm: LlmClient, input: { now: Buffer; earlier: Buffer[]; items: SetItem[]; against: string[]; projectId?: string; model?: string }): Promise<SetContinuityResult> {
  const base = { version: SET_CONTINUITY_VERSION, against: input.against, items: input.items } as const;
  if (!input.items.length || !input.earlier.length) return { ...base, problems: [], warnings: [] };
  const n = input.earlier.length;
  try {
    const { value, model } = await llm.structured(SetContinuityReplySchema, {
      purpose: "continuity",
      system: SET_CONTINUITY_SYSTEM,
      prompt: setContinuityPrompt({ earlier: n, items: input.items }),
      images: [...input.earlier, input.now].map((data) => ({ mimeType: "image/png", data })),
      ...(input.projectId ? { projectId: input.projectId } : {}),
      ...(input.model ? { model: input.model } : {}),
      check: (v) => checkSetContinuityReply(v, input.items, n),
    });
    const { hard, soft } = setContinuityProblems(input.items, value);
    return { ...base, problems: [...hard, ...soft], warnings: [], reply: value, model };
  } catch (err) {
    if (err instanceof LlmOutputError) return { ...base, problems: [], warnings: ["set continuity could not be checked (malformed judge reply): not checked"] };
    throw err;
  }
}

type PlanShot = { id: string; locationId: string | null; scene?: number; endState?: string };
type Plan = { blocking?: Blocking[]; shots?: PlanShot[] };

/** Pure: a keyframe node as the check sees it (its resolved spec + its plan shot). */
export function setShotOf(node: Pick<Node, "planKey" | "params">, plan: Plan): SetShot | undefined {
  const shot = plan.shots?.find((s) => s.id === node.planKey);
  if (!shot) return undefined;
  const spec = (node.params as { spec?: Partial<ResolvedSpec> }).spec;
  const changes = [shot.endState, spec?.actionEnd, spec?.actionLater].filter((x): x is string => !!x);
  return {
    shotId: shot.id, locationId: shot.locationId, ...(shot.scene !== undefined ? { scene: shot.scene } : {}),
    ...(spec?.place?.interior !== undefined ? { interior: spec.place.interior } : {}),
    ...(spec?.time ? { time: spec.time } : {}), ...(spec?.light ? { light: spec.light } : {}), ...(spec?.lightChange ? { lightChange: spec.lightChange } : {}),
    ...(spec?.setDressing ? { setDressing: spec.setDressing } : {}),
    ...(spec?.wardrobe ? { wardrobe: spec.wardrobe.map((w) => ({ characterId: w.characterId, name: w.name, ...(w.state ? { state: w.state } : {}) })) } : {}),
    ...(spec?.objectStates?.length ? { objectStates: spec.objectStates.map((o) => ({ name: o.name, start: o.start })) } : {}),
    ...(changes.length ? { changes } : {}),
    // gap #17: the shot's planned impossible elements are planned changes (never a broken set)
    ...(spec?.surreal?.length ? { surreal: spec.surreal.map(surrealText) } : {}),
  };
}

/**
 * Pure: which earlier keyframes to compare with: approved ones (succeeded, with an image) of the same set, the nearest
 * and the set's first one (the master), at most SET_MAX_EARLIER. `earlier` is nearest first.
 */
export function pickEarlier<N extends Pick<Node, "planKey" | "params" | "status" | "outputKey">>(now: SetShot, earlier: readonly N[], plan: Plan): { node: N; shot: SetShot }[] {
  const same = earlier
    .filter((n) => n.status === "succeeded" && !!n.outputKey)
    .map((node) => ({ node, shot: setShotOf(node, plan) }))
    .filter((x): x is { node: N; shot: SetShot } => !!x.shot && sameSet(plan, x.shot, now));
  if (same.length <= SET_MAX_EARLIER) return same;
  return [same[0]!, same[same.length - 1]!].slice(0, SET_MAX_EARLIER);
}

/**
 * The gate's entry: undefined when there is nothing to check (no plan shot, no earlier approved keyframe of the set,
 * or every item is a planned change). `earlierShots` is the gate's own graph walk (nearest first, with samePlace).
 */
export async function setContinuityFor(
  deps: Pick<Deps, "llm" | "prisma" | "storage">,
  node: Node,
  image: Buffer,
  earlierShots: (node: Node) => Promise<{ node: Node; samePlace: boolean }[]>,
  opts: { projectId: string; model?: string },
): Promise<SetContinuityResult | undefined> {
  if (node.type !== "shot_keyframe" || !node.planKey) return undefined;
  const session = await deps.prisma.quickstartSession.findFirst({ where: { projectId: node.projectId }, orderBy: { createdAt: "desc" }, select: { plan: true } });
  const plan = (session?.plan ?? {}) as Plan;
  const now = setShotOf(node, plan);
  if (!now) return undefined;
  const raw = (await earlierShots(node)).filter((s) => s.samePlace).map((s) => s.node);
  // Leftovers L1: keyframes of one set judged in the same batch: an earlier shot still being made is compared through its
  // latest candidate image (so no shot is compared with fewer earlier shots than it should); one with no image yet is
  // named in a warning (never silently left out)
  const { nodes: before, candidates, notCompared } = await withBatchCandidates(deps, raw, (n) => { const s = setShotOf(n, plan); return !!s && sameSet(plan, s, now); });
  const picked = pickEarlier(now, before, plan);
  const waiting = notCompared.map((id) => `set continuity: shot ${id} of this set is still being made (no image yet): not compared`);
  if (!picked.length) return waiting.length ? { version: SET_CONTINUITY_VERSION, problems: [], warnings: waiting, against: [], items: [] } : undefined;
  const items = setContinuityItems(now, picked.map((p) => p.shot), blockingFor(plan, now));
  if (!items.length) return undefined;
  const earlier = await Promise.all(picked.map((p) => deps.storage.get(p.node.outputKey!)));
  const viaCandidate = picked.map((p) => p.shot.shotId).filter((id) => candidates.includes(id));
  const r = await checkSetContinuity(deps.llm, { now: image, earlier, items, against: picked.map((p) => p.shot.shotId), projectId: opts.projectId, ...(opts.model ? { model: opts.model } : {}) });
  return { ...r, warnings: [...r.warnings, ...waiting], ...(viaCandidate.length ? { candidates: viaCandidate } : {}) };
}

const IN_FLIGHT = ["queued", "running", "waiting_quota"];
type BatchRequest = { batch?: { candidates?: { key?: string }[] } } | null;

/**
 * Earlier keyframes as the check can use them: approved ones as they are; one of the same set still being made (in the
 * same batch) as its latest batch candidate (job.request.batch.candidates, stored before judging). Pure apart from the
 * job reads (only for in-flight same-set nodes).
 */
export async function withBatchCandidates<N extends Pick<Node, "id" | "planKey" | "params" | "status" | "outputKey">>(
  deps: Pick<Deps, "prisma">, earlier: readonly N[], inSet: (n: N) => boolean,
): Promise<{ nodes: N[]; candidates: string[]; notCompared: string[] }> {
  const nodes: N[] = [], candidates: string[] = [], notCompared: string[] = [];
  for (const n of earlier) {
    if (!IN_FLIGHT.includes(n.status) || !inSet(n)) { nodes.push(n); continue; }
    const job = await deps.prisma.job.findFirst({ where: { nodeId: n.id, kind: "generation", status: { in: IN_FLIGHT as never } }, orderBy: { createdAt: "desc" }, select: { request: true } });
    const key = (job?.request as BatchRequest)?.batch?.candidates?.at(-1)?.key;
    if (key) { nodes.push({ ...n, status: "succeeded", outputKey: key }); candidates.push(n.planKey ?? n.id); }
    else { nodes.push(n); notCompared.push(n.planKey ?? n.id); }
  }
  return { nodes, candidates, notCompared };
}
