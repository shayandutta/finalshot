import type { Prisma } from "@frameloop/db";
import { estimateCredits, type DagEdge, type NodeType, type StalePreview } from "@frameloop/shared";
import { currentHashes, isOutputValid } from "@frameloop/shared/hash";

type Tx = Prisma.TransactionClient;
type NodeRow = Awaited<ReturnType<Tx["node"]["findMany"]>>[number];

/** Current content hash of every node in a project (SPEC §5.3). */
export async function projectHashes(tx: Tx, projectId: string) {
  const [nodes, edges] = await Promise.all([
    tx.node.findMany({ where: { projectId } }),
    tx.edge.findMany({ where: { projectId } }),
  ]);
  const dagEdges: DagEdge[] = edges.map((e) => ({ from: e.fromNodeId, to: e.toNodeId }));
  const hashes = currentHashes(
    nodes.map((n) => ({ id: n.id, type: n.type, params: n.params, provider: n.provider, modelId: n.modelId, seed: n.seed })),
    dagEdges,
  );
  return { nodes, hashes };
}

/**
 * Re-derive stale flags after any graph change (SPEC §5.4):
 * - a succeeded node whose output no longer matches its current hash -> stale
 * - a stale node whose hash matches its existing output again -> succeeded
 *   (e.g. an edit was undone: reuse the output, never pay twice)
 * Nodes without an output (idle, failed) and in-flight nodes (queued, running)
 * are left alone; the worker re-checks the hash when a job finishes.
 * Never regenerates anything.
 */
export async function recomputeStatuses(tx: Tx, projectId: string): Promise<{ newlyStale: string[]; nodes: NodeRow[] }> {
  const { nodes, hashes } = await projectHashes(tx, projectId);
  const toStale: string[] = [];
  const toReuse: string[] = [];

  for (const n of nodes) {
    if (!n.outputHash) continue;
    const valid = isOutputValid(n.outputHash, hashes.get(n.id)!);
    if (!valid && n.status === "succeeded") toStale.push(n.id);
    if (valid && n.status === "stale") toReuse.push(n.id);
  }

  if (toStale.length) await tx.node.updateMany({ where: { id: { in: toStale } }, data: { status: "stale" } });
  if (toReuse.length) await tx.node.updateMany({ where: { id: { in: toReuse } }, data: { status: "succeeded" } });

  // reflect the updates in memory so callers do not need to re-query
  const updated = nodes.map((n) =>
    toStale.includes(n.id) ? { ...n, status: "stale" as const } : toReuse.includes(n.id) ? { ...n, status: "succeeded" as const } : n,
  );
  return { newlyStale: toStale, nodes: updated };
}

/** "N nodes stale, estimated cost X credits" for the UI. */
export function stalePreview(nodes: Pick<NodeRow, "id" | "type" | "params" | "status">[], newlyStale: string[] = []): StalePreview {
  const stale = nodes.filter((n) => n.status === "stale");
  return {
    newlyStale,
    staleNodeIds: stale.map((n) => n.id),
    estimatedCredits: stale.reduce((sum, n) => sum + estimateCredits(n.type as NodeType, n.params as Record<string, unknown>), 0),
  };
}

/** Serialize graph edits per project, so two concurrent edge adds cannot form a cycle together. */
export async function lockProject(tx: Tx, projectId: string): Promise<void> {
  await tx.$queryRaw`SELECT id FROM "Project" WHERE id = ${projectId} FOR UPDATE`;
}
