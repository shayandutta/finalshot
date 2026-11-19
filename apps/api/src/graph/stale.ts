import { projectHashes, type Prisma } from "@frameloop/db";
import { estimateCredits, type NodeType, type StalePreview } from "@frameloop/shared";
import { isOutputValid } from "@frameloop/shared/hash";

export { lockProject, projectHashes } from "@frameloop/db";

type Tx = Prisma.TransactionClient;
type NodeRow = Awaited<ReturnType<Tx["node"]["findMany"]>>[number];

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
