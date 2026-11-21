import type { PrismaClient, Storage } from "@frameloop/db";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { probe } from "./media";
import type { GoldenIdea, PlanLite, RunRecord } from "./types";

/**
 * Turn a project (plan, nodes, jobs, outputs) into a golden run folder: run.json + every image
 * and clip the pipeline made, plus each job's exact request (prompt, input count, judge verdicts).
 */
export async function collectRun(
  prisma: PrismaClient, storage: Storage, dir: string,
  base: Pick<RunRecord, "idea" | "mode" | "projectId" | "sessionId" | "status" | "error" | "startedAt" | "referenceAssetIds">,
): Promise<RunRecord> {
  await mkdir(join(dir, "keyframes"), { recursive: true });
  await mkdir(join(dir, "refs"), { recursive: true });
  await mkdir(join(dir, "clips"), { recursive: true });
  const projectId = base.projectId!;
  const session = base.sessionId ? await prisma.quickstartSession.findUnique({ where: { id: base.sessionId } }) : null;
  const plan = (session?.plan ?? null) as PlanLite | null;
  const nodes = await prisma.node.findMany({ where: { projectId }, orderBy: { createdAt: "asc" } });
  const jobs = await prisma.job.findMany({ where: { projectId }, include: { node: { select: { type: true } } }, orderBy: { createdAt: "asc" } });
  const run: RunRecord = {
    ...base, finishedAt: new Date().toISOString(), plan,
    nodes: nodes.map((n) => ({ id: n.id, type: n.type, modelId: n.modelId, status: n.status, planKey: n.planKey, params: n.params as Record<string, unknown> })),
    jobs: jobs.map((j) => ({
      id: j.id, nodeId: j.nodeId, type: j.node.type, provider: j.provider, status: j.status,
      costUsd: j.costUsd == null ? null : Number(j.costUsd), estimateUsd: Number(j.estimateUsd),
      request: (j.request ?? null) as Record<string, unknown> | null, error: j.error, createdAt: j.createdAt.toISOString(), finishedAt: j.finishedAt?.toISOString() ?? null,
    })),
    keyframes: [], refs: [], clips: [], film: null,
  };
  const save = async (key: string, rel: string) => {
    await writeFile(join(dir, rel), await storage.get(key));
    return rel;
  };
  for (const n of nodes) {
    if (!n.outputKey || n.status !== "succeeded") continue;
    const node = run.nodes.find((x) => x.id === n.id)!;
    if (n.type === "shot_keyframe") {
      const rel = await save(n.outputKey, `keyframes/${n.planKey ?? n.id}.png`);
      const p = await probe(join(dir, rel));
      run.keyframes.push({ shotId: n.planKey ?? n.id, file: rel, width: p.width, height: p.height });
      node.file = rel;
    } else if (n.type === "character_sheet" || n.type === "location_ref") {
      const rel = await save(n.outputKey, `refs/${n.type}-${n.planKey ?? n.id}.png`);
      run.refs.push({ planKey: n.planKey ?? n.id, type: n.type, file: rel });
      node.file = rel;
    } else if (n.type === "shot_video") {
      const rel = await save(n.outputKey, `clips/${n.planKey ?? n.id}.mp4`);
      const p = await probe(join(dir, rel));
      run.clips.push({ shotId: n.planKey ?? n.id, file: rel, modelId: n.modelId, ...p });
      node.file = rel;
    } else if (n.type === "final_film") {
      const rel = await save(n.outputKey, "film.mp4");
      const p = await probe(join(dir, rel));
      run.film = { file: rel, width: p.width, height: p.height, duration: p.duration };
      node.file = rel;
      // A7: finishing keeps the raw film too; save it so the report shows raw | finished side by side
      const rawKey = run.jobs.map((j) => (j.request as { finish?: { rawKey?: string } } | null)?.finish?.rawKey).find(Boolean);
      if (rawKey) run.film.raw = await save(rawKey, "film.raw.mp4");
    }
  }
  const order = new Map((plan?.shots ?? []).map((s, i) => [s.id, i]));
  run.keyframes.sort((a, b) => (order.get(a.shotId) ?? 99) - (order.get(b.shotId) ?? 99));
  run.clips.sort((a, b) => (order.get(a.shotId) ?? 99) - (order.get(b.shotId) ?? 99));
  return run;
}

export const ideaStub = (id: string, ideas: GoldenIdea[]) => {
  const idea = ideas.find((i) => i.id === id);
  if (!idea) throw new Error(`no golden idea "${id}" (evals/golden/ideas.json)`);
  return idea;
};
