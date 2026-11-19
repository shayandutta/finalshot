import type { Node, Prisma } from "@frameloop/db";

type Db = Prisma.TransactionClient;
export type Score = "green" | "amber" | "red";

/**
 * Which shot videos go into "Re-render final". Default = the current verdict:
 * green/amber pre-selected, red not. The user's toggle (Node.approved) wins.
 */
export async function shotApprovals(db: Db, projectId: string): Promise<Map<string, { video: Node; approved: boolean; score: Score | null }>> {
  const [videos, results] = await Promise.all([
    db.node.findMany({ where: { projectId, type: "shot_video" }, orderBy: { createdAt: "asc" } }),
    db.continuityResult.findMany({ where: { node: { projectId } }, orderBy: { createdAt: "desc" }, include: { job: { select: { inputHash: true } } } }),
  ]);
  const out = new Map<string, { video: Node; approved: boolean; score: Score | null }>();
  for (const video of videos) {
    const current = video.outputHash ? results.find((r) => r.nodeId === video.id && r.job.inputHash === video.outputHash) : undefined;
    const score = (current?.score ?? null) as Score | null;
    const byVerdict = score === "green" || score === "amber";
    out.set(video.id, { video, score, approved: !!video.outputKey && (video.approved ?? byVerdict) });
  }
  return out;
}
