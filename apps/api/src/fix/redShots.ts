import type { Node, Prisma } from "@frameloop/db";

type Db = Prisma.TransactionClient;

export interface RedShot {
  video: Node;
  keyframe: Node;
  characters: Node[];
  reason: string;
}

/**
 * Shot videos whose CURRENT output (latest verdict for its outputHash) is red,
 * with the keyframe and characters behind them (walked from the DAG).
 */
export async function findRedShots(db: Db, projectId: string): Promise<RedShot[]> {
  const [nodes, edges, results] = await Promise.all([
    db.node.findMany({ where: { projectId } }),
    db.edge.findMany({ where: { projectId } }),
    db.continuityResult.findMany({
      where: { node: { projectId } },
      orderBy: { createdAt: "desc" },
      include: { job: { select: { inputHash: true } } },
    }),
  ]);
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const parents = (id: string) => edges.filter((e) => e.toNodeId === id).map((e) => byId.get(e.fromNodeId)!);

  const red: RedShot[] = [];
  for (const video of nodes) {
    if (video.type !== "shot_video" || !video.outputHash) continue;
    const latest = results.find((r) => r.nodeId === video.id && r.job.inputHash === video.outputHash);
    if (latest?.score !== "red") continue;
    const keyframe = parents(video.id).find((p) => p.type === "shot_keyframe");
    if (!keyframe) continue;
    red.push({ video, keyframe, characters: parents(keyframe.id).filter((p) => p.type === "character_sheet"), reason: latest.reason });
  }
  return red;
}
