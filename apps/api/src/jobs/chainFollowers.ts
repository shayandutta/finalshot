import type { Node, Prisma } from "@frameloop/db";

type Tx = Prisma.TransactionClient;

/** GAPS_1126 #2's job record (worker generation/chainFrame.ts): which take of which shot a clip continued from. */
export type ChainedFrameRecord = { fromShotId?: string; fromNodeId?: string; fromJobId?: string; source?: string; use?: string; notUsed?: string };

/** A shot video whose CURRENT take started from (or was given) the last frame of a take of another shot. */
export interface ChainedFollower {
  node: Node;
  /** the follower's current take (the job whose output the node shows) */
  takeId: string;
  chain: ChainedFrameRecord;
}

/** What a follower's new job records (job.request.rechain; the worker keeps it on the request). */
export interface RechainRecord {
  after: "retake" | "regenerate" | "pick";
  /** the shot whose take changed, and the take this clip had continued from (no longer used) */
  ofShotId: string | null;
  ofNodeId: string;
  staleFromJobId?: string;
  reason: string;
}

export const chainOf = (request: unknown): ChainedFrameRecord | undefined => {
  const c = (request as { chainedFrame?: ChainedFrameRecord } | null)?.chainedFrame;
  return c && c.use && c.fromNodeId ? c : undefined;
};

/**
 * Leftovers L1 (GAPS #2): the shot videos of the project whose current take was chained to a take of `fromNodeId`
 * (job.request.chainedFrame.fromNodeId, with a `use`). Read from the job records, never the plan: only frames that
 * were really used count.
 */
export async function chainedFollowers(tx: Tx, projectId: string, fromNodeId: string): Promise<ChainedFollower[]> {
  const nodes = await tx.node.findMany({ where: { projectId, type: "shot_video", outputKey: { not: null }, id: { not: fromNodeId } } });
  if (!nodes.length) return [];
  const takes = await tx.job.findMany({ where: { projectId, kind: "generation", status: "succeeded", nodeId: { in: nodes.map((n) => n.id) } }, select: { id: true, nodeId: true, outputKey: true, request: true } });
  const out: ChainedFollower[] = [];
  for (const node of nodes) {
    const take = takes.find((t) => t.nodeId === node.id && t.outputKey === node.outputKey);
    const chain = chainOf(take?.request);
    if (take && chain?.fromNodeId === fromNodeId) out.push({ node, takeId: take.id, chain });
  }
  return out;
}

/**
 * A take of `follower` that continued from exactly `fromJobId` and is still valid for its current version (same input
 * hash): picking it costs $0. Newest first.
 */
export async function followerTakeFrom(tx: Tx, follower: Node, fromJobId: string, hash: string): Promise<{ id: string; outputKey: string; request: unknown } | undefined> {
  const takes = await tx.job.findMany({ where: { nodeId: follower.id, kind: "generation", status: "succeeded", outputKey: { not: null }, inputHash: hash }, select: { id: true, outputKey: true, request: true }, orderBy: { finishedAt: "desc" } });
  const t = takes.find((j) => chainOf(j.request)?.fromJobId === fromJobId);
  return t ? { id: t.id, outputKey: t.outputKey!, request: t.request } : undefined;
}
