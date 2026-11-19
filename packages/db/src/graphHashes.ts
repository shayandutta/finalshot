import type { Prisma } from "../generated/client";
import type { DagEdge } from "@frameloop/shared";
import { currentHashes } from "@frameloop/shared/hash";

/**
 * Current content hash of every node in a project (SPEC §5.3).
 * Shared by the API (stale marking, job creation) and the worker
 * (deciding if a finished output still matches the node's recipe).
 */
export async function projectHashes(tx: Prisma.TransactionClient, projectId: string) {
  const [nodes, edges] = await Promise.all([
    tx.node.findMany({ where: { projectId } }),
    tx.edge.findMany({ where: { projectId } }),
  ]);
  const dagEdges: DagEdge[] = edges.map((e) => ({ from: e.fromNodeId, to: e.toNodeId }));
  const hashes = currentHashes(
    nodes.map((n) => ({ id: n.id, type: n.type, params: n.params, provider: n.provider, modelId: n.modelId, seed: n.seed })),
    dagEdges,
  );
  return { nodes, edges, dagEdges, hashes };
}

/** Serialize graph edits and job creation per project (row lock on the project). */
export async function lockProject(tx: Prisma.TransactionClient, projectId: string): Promise<void> {
  await tx.$queryRaw`SELECT id FROM "Project" WHERE id = ${projectId} FOR UPDATE`;
}
