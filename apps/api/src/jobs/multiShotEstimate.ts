import type { Node, Prisma } from "@frameloop/db";
import { multiShotTarget, multiShotUsd, type GenInput, type ProviderRegistry } from "@frameloop/providers";
import { groupOf, multiShotGroups, multiShotOn, type NodeType } from "@frameloop/shared";
import { IN_FLIGHT } from "./plan";

type Tx = Prisma.TransactionClient;
type PlanShots = { shots: { id: string; order: number; locationId: string | null; durationSec: number }[] };

export interface GroupEstimate {
  groupId: string;
  /** "call": this job makes the group's ONE call (the group's first shot, or any member on a retake); "member": the
   * group's first shot is being made in the same batch / already, so this shot keeps its part at $0 */
  role: "call" | "member";
  usd: number;
}

/**
 * Leftovers L1 (gap #10, MULTI_SHOT=1, off by default): the per-job $ estimate at job creation for a grouped shot, the
 * same groups the worker makes (shared multiShotGroups over providers multiShotTarget). The group's first shot (or the
 * member being retaken: a retake regenerates the whole group) is priced as ONE call at the group's total seconds; a
 * member whose first shot is in the same batch or already being made is $0 (its part comes from that call).
 * undefined = price it per shot as before (MULTI_SHOT off, not grouped, no plan, or its group's first shot is not being
 * made: the worker then makes it alone). FILM_BUDGET_USD admission therefore counts a group once, not per shot.
 * NOT MEASURED: a group that falls back to solo at job time (call refused / failed) spends per shot on members
 * estimated at $0 here (the worker's group-call budget check runs before that).
 */
export async function groupJobEstimate(tx: Tx, registry: Pick<ProviderRegistry, "has" | "get">, node: Node, size: { width: number; height: number }, opts: { env?: Record<string, string | undefined>; batch?: ReadonlySet<string> } = {}): Promise<GroupEstimate | undefined> {
  const env = opts.env ?? process.env;
  const params = (node.params ?? {}) as Record<string, unknown>;
  if (!multiShotOn(env) || node.type !== "shot_video" || !node.planKey || params.bridge || !registry.has(node.modelId)) return undefined;
  const session = await tx.quickstartSession.findFirst({ where: { projectId: node.projectId }, orderBy: { createdAt: "desc" }, select: { plan: true } });
  const plan = session?.plan as PlanShots | null | undefined;
  if (!plan || !Array.isArray(plan.shots)) return undefined;
  const videos = await tx.node.findMany({ where: { projectId: node.projectId, type: "shot_video" } });
  const byShot = new Map(videos.filter((n) => n.planKey && !(n.params as { bridge?: unknown } | null)?.bridge).map((n) => [n.planKey!, n]));
  const modelOf = (n: Node | undefined) => (n && registry.has(n.modelId) ? multiShotTarget(registry.get(n.modelId), n)?.model : undefined);
  const groups = multiShotGroups(plan as Parameters<typeof multiShotGroups>[0], (s) => modelOf(byShot.get(s.id)));
  const g = groupOf(groups, node.planKey);
  const target = multiShotTarget(registry.get(node.modelId), node);
  if (!g || !target) return undefined;
  const members = g.group.shotIds.map((id) => byShot.get(id)!);
  const inputs: GenInput[] = members.map((m) => {
    const p = (m.params ?? {}) as Record<string, unknown>;
    return { nodeType: "shot_video" as NodeType, params: p, prompt: "", seed: m.seed, width: size.width, height: size.height, durationSec: typeof p.durationSec === "number" ? p.durationSec : 5, refImages: [] };
  });
  const usd = multiShotUsd(target, inputs);
  // the same order as the worker's multiShotDecision: the first shot calls; a member waits for a first shot that is being
  // made; a member made again on its own (a retake) calls for the whole group; otherwise it is made alone
  if (g.index === 0) return { groupId: g.group.id, role: "call", usd };
  const leader = members[0]!;
  if (opts.batch?.has(leader.id) || (IN_FLIGHT as readonly string[]).includes(leader.status)) return { groupId: g.group.id, role: "member", usd: 0 };
  const retake = (await tx.job.count({ where: { nodeId: node.id, kind: "generation", status: "succeeded" } })) > 0;
  return retake ? { groupId: g.group.id, role: "call", usd } : undefined;
}
