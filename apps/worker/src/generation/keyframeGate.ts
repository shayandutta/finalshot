import { QuotaExceededError } from "@frameloop/llm";
import { ProviderQuotaError } from "@frameloop/providers";
import { keyframeGateProblems, type ShotVerdict } from "@frameloop/shared";
import type { Node } from "@frameloop/db";
import type { Deps } from "../deps";
import { judgeShot } from "../continuity/judge";

export interface GateResult {
  ok: boolean;
  problems: string[];
  planned: number;
  verdict: Pick<ShotVerdict, "score" | "medium" | "people" | "samePersonRepeated" | "reason" | "criteria" | "model">;
}

/**
 * Keyframe gate (HOTFIX, minimal QUICKSTART_MASTERPLAN §5.4): before a keyframe can feed a
 * video, the judge looks at it with the shot's references. It must be a photograph, show
 * exactly the planned number of people (no copies of one person: image models copy the
 * layout of reference images) and not be red.
 * A judge quota error is a ProviderQuotaError, so the keyframe waits (waiting_quota) instead
 * of going to video unchecked.
 */
export async function gateKeyframe(deps: Deps, args: { node: Node; parents: Node[]; image: Buffer; projectId: string }): Promise<GateResult> {
  const characters = args.parents.filter((p) => p.type === "character_sheet");
  const location = args.parents.find((p) => p.type === "location_ref");
  const get = (n: Node) => deps.storage.get(n.outputKey!);
  const text = (n: Node) => String((n.params as { description?: string }).description ?? "");
  let verdict: ShotVerdict;
  try {
    verdict = await judgeShot(deps.llm, {
      frames: [args.image],
      sheets: await Promise.all(characters.filter((c) => c.outputKey).map(get)),
      location: location?.outputKey ? await get(location) : undefined,
      characters: characters.map(text),
      locationText: location ? text(location) : undefined,
      action: String((args.node.params as { action?: string }).action ?? ""),
      projectId: args.projectId,
    });
  } catch (err) {
    if (err instanceof QuotaExceededError) throw new ProviderQuotaError(`keyframe check waiting for the judge's quota: ${err.message}`);
    throw err;
  }
  const problems = keyframeGateProblems(verdict, characters.length);
  const { score, medium, people, samePersonRepeated, reason, criteria, model } = verdict;
  return { ok: problems.length === 0, problems, planned: characters.length, verdict: { score, medium, people, samePersonRepeated, reason, criteria, model } };
}

/** On with a real judge. Canned fixture replies cannot count people, so mock runs skip it unless KEYFRAME_GATE=1 (tests). */
export function keyframeGateOn(deps: Pick<Deps, "llm">): boolean {
  if (process.env.KEYFRAME_GATE === "0") return false;
  return deps.llm.provider !== "fixture" || process.env.KEYFRAME_GATE === "1";
}
