import { QuotaExceededError } from "@frameloop/llm";
import { ProviderQuotaError } from "@frameloop/providers";
import { keyframeGateProblems, type ShotVerdict } from "@frameloop/shared";
import type { Node } from "@frameloop/db";
import type { Deps } from "../deps";
import { judgeShot } from "../continuity/judge";
import { dominantHueShare } from "../media/hue";
import { compositionSimilarity, DUPLICATE_COMPOSITION } from "../media/frames";

export interface GateResult {
  ok: boolean;
  problems: string[];
  warnings: string[]; // shown, not blocking (e.g. one-colour light)
  hueShare: number;
  planned: number;
  verdict: Pick<ShotVerdict, "score" | "medium" | "people" | "samePersonRepeated" | "reason" | "checks" | "accessories" | "model" | "shotMatch" | "interior">;
  duplicateOf?: { nodeId: string; similarity: number };
  /** a hard fail (wrong medium, people count, indoor/outdoor, duplicate): never picked */
  hard: boolean;
}

/**
 * Keyframe gate (HOTFIX, minimal QUICKSTART_MASTERPLAN §5.4): before a keyframe can feed a
 * video, the judge looks at it with the shot's references. It must be a photograph, show
 * exactly the planned number of people (no copies of one person: image models copy the
 * layout of reference images) and not be red.
 * A judge quota error is a ProviderQuotaError, so the keyframe waits (waiting_quota) instead
 * of going to video unchecked.
 */
/** Above this share of coloured pixels in one 60° hue window the light is "one colour" (Paratha: 0.996-1.0). */
export const ONE_HUE_SHARE = 0.92;

export async function gateKeyframe(deps: Deps, args: { node: Node; parents: Node[]; image: Buffer; projectId: string }): Promise<GateResult> {
  // references are checked on their own: photograph, and exactly one person (character) or none (place)
  if (args.node.type === "character_sheet" || args.node.type === "location_ref") return gateReference(deps, args);
  const sheets = args.parents.filter((p) => p.type === "character_sheet");
  const characters = sheets.filter((p) => (p.params as { kind?: string }).kind === undefined || (p.params as { kind?: string }).kind === "person");
  const location = args.parents.find((p) => p.type === "location_ref");
  const get = (n: Node) => deps.storage.get(n.outputKey!);
  const text = (n: Node) => String((n.params as { description?: string }).description ?? "");
  const params = args.node.params as { action?: string; firstFrame?: string; people?: number; accessories?: string[] };
  const project = await deps.prisma.project.findUnique({ where: { id: args.projectId }, select: { judgeModel: true } });
  let verdict: ShotVerdict;
  try {
    verdict = await judgeShot(deps.llm, {
      frames: [args.image],
      sheets: await Promise.all(sheets.filter((c) => c.outputKey).map(get)),
      location: location?.outputKey ? await get(location) : undefined,
      characters: sheets.map(text),
      locationText: location ? text(location) : undefined,
      action: String(params.action ?? ""),
      shotPlan: params.firstFrame, // R3: judged against its own planned first frame
      plannedPeople: typeof params.people === "number" ? params.people : characters.length,
      interior: location ? (location.params as { interior?: boolean }).interior : undefined,
      accessories: params.accessories,
      model: project?.judgeModel ?? undefined,
      projectId: args.projectId,
    });
  } catch (err) {
    if (err instanceof QuotaExceededError) throw new ProviderQuotaError(`keyframe check waiting for the judge's quota: ${err.message}`);
    throw err;
  }
  // planned people: every person in the shot (recurring ones have a reference, one-shot ones only text)
  const planned = typeof params.people === "number" ? params.people : characters.length;
  const interior = location ? (location.params as { interior?: boolean }).interior : undefined;
  const problems = keyframeGateProblems(verdict, planned, { interior });
  // R3 distinctness (programmatic): never the same picture as another shot of this film
  const duplicateOf = await duplicateOfOther(deps, args.node, args.image);
  if (duplicateOf) problems.push(`the same picture as another shot (composition ${duplicateOf.similarity.toFixed(2)}): change size, angle or placement`);
  const r = result(problems, planned, verdict, await hueWarnings(args.image));
  return { ...r, hard: r.hard || !!duplicateOf, ...(duplicateOf ? { duplicateOf } : {}) };
}

async function duplicateOfOther(deps: Deps, node: Node, image: Buffer): Promise<{ nodeId: string; similarity: number } | undefined> {
  const others = await deps.prisma.node.findMany({ where: { projectId: node.projectId, type: "shot_keyframe", status: "succeeded", outputKey: { not: null }, id: { not: node.id } } });
  for (const o of others) {
    const similarity = await compositionSimilarity(image, await deps.storage.get(o.outputKey!)).catch(() => 0);
    if (similarity >= DUPLICATE_COMPOSITION) return { nodeId: o.id, similarity: Math.round(similarity * 1000) / 1000 };
  }
  return undefined;
}

/**
 * Reference images (QUICKSTART_MASTERPLAN §5.10 item 1): FLUX.2 copies the STYLE of its reference
 * images too, so a drawn reference makes every keyframe drawn. A reference must be a photograph
 * with exactly one person (character) or nobody (place) before any keyframe may use it.
 */
async function gateReference(deps: Deps, args: { node: Node; image: Buffer; projectId: string }): Promise<GateResult> {
  const kind = (args.node.params as { kind?: string }).kind;
  const planned = args.node.type === "character_sheet" && (!kind || kind === "person") ? 1 : 0;
  const project = await deps.prisma.project.findUnique({ where: { id: args.projectId }, select: { judgeModel: true } });
  let verdict: ShotVerdict;
  try {
    verdict = await judgeShot(deps.llm, {
      frames: [args.image], sheets: [], characters: [],
      action: planned
        ? `Reference photo of one person, full body, facing the camera, plain backdrop: ${String((args.node.params as { description?: string }).description ?? "")}`
        : kind ? `Reference photo of the ${kind} alone on a plain backdrop, no people: ${String((args.node.params as { description?: string }).description ?? "")}`
        : `Reference photo of an empty place, no people: ${String((args.node.params as { description?: string }).description ?? "")}`,
      model: project?.judgeModel ?? undefined,
      projectId: args.projectId,
    });
  } catch (err) {
    if (err instanceof QuotaExceededError) throw new ProviderQuotaError(`reference check waiting for the judge's quota: ${err.message}`);
    throw err;
  }
  // identity/outfit scores mean nothing without references: only medium + people count
  const problems = keyframeGateProblems({ ...verdict, score: "green" }, planned);
  return result(problems, planned, verdict, await hueWarnings(args.image));
}

async function hueWarnings(image: Buffer): Promise<{ warnings: string[]; hueShare: number }> {
  const { share, saturated } = await dominantHueShare(image).catch(() => ({ share: 0, saturated: 0 }));
  const flat = saturated > 0.5 && share > ONE_HUE_SHARE;
  return { warnings: flat ? [`one-colour light (${Math.round(share * 100)}% of the colour in one hue band)`] : [], hueShare: Math.round(share * 1000) / 1000 };
}

function result(problems: string[], planned: number, v: ShotVerdict, hue: { warnings: string[]; hueShare: number }): GateResult {
  const { score, medium, people, samePersonRepeated, reason, checks, accessories, model, shotMatch, interior } = v;
  const soft = (p: string) => /^(camera size|pose|action) doesn't match the plan|^accessory missing/.test(p);
  return { ok: problems.length === 0, problems, hard: problems.some((p) => !soft(p)), ...hue, planned, verdict: { score, medium, people, samePersonRepeated, reason, checks, accessories, model, shotMatch, interior } };
}

/** On with a real judge. Canned fixture replies cannot count people, so mock runs skip it unless KEYFRAME_GATE=1 (tests). */
export function keyframeGateOn(deps: Pick<Deps, "llm">): boolean {
  if (process.env.KEYFRAME_GATE === "0") return false;
  return deps.llm.provider !== "fixture" || process.env.KEYFRAME_GATE === "1";
}
