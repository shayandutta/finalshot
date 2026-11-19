import type { PrismaClient } from "@frameloop/db";
import type { Storage } from "@frameloop/db";

export interface ContinuityView {
  score: "green" | "amber" | "red";
  reason: string;
  sameFace: number;
  outfitMatches: boolean;
  settingConsistent: boolean;
  frameUrls: string[];
  checkedAt: string;
}

/**
 * For each node: the latest continuity verdict for its CURRENT output (a verdict
 * for an older output is not shown), plus whether a check is queued/running.
 */
export async function continuityByNode(prisma: PrismaClient, storage: Storage, projectId: string, nodes: { id: string; outputHash: string | null }[]) {
  const [results, jobs] = await Promise.all([
    prisma.continuityResult.findMany({
      where: { node: { projectId } },
      orderBy: { createdAt: "desc" },
      include: { job: { select: { inputHash: true } } },
    }),
    prisma.job.findMany({
      where: { projectId, kind: "continuity", status: { in: ["queued", "running", "waiting_quota"] } },
      select: { nodeId: true, status: true },
    }),
  ]);

  const out = new Map<string, { continuity: ContinuityView | null; continuityJob: string | null }>();
  for (const node of nodes) {
    const r = results.find((x) => x.nodeId === node.id && x.job.inputHash === node.outputHash);
    const job = jobs.find((j) => j.nodeId === node.id);
    out.set(node.id, {
      continuityJob: job?.status ?? null,
      continuity: r
        ? {
            score: r.score,
            reason: r.reason,
            sameFace: r.sameFace,
            outfitMatches: r.outfitMatches,
            settingConsistent: r.settingConsistent,
            frameUrls: await Promise.all((r.framesKeys as string[]).map((k) => storage.presignedUrl(k, 3600))),
            checkedAt: r.createdAt.toISOString(),
          }
        : null,
    });
  }
  return out;
}
