/**
 * Memory M1 collector (docs/ENTERPRISE_PLAN.md §7): every finished keyframe / clip take in the DB -> ShotMemory rows
 * (idempotent: keyed by jobId, rebuilt from the source rows each time; ShotRating rows are inputs, never rebuilt).
 *   pnpm --filter @frameloop/worker exec tsx src/memory/collect.ts            # upsert into ShotMemory
 *   pnpm --filter @frameloop/worker exec tsx src/memory/collect.ts --dry      # no DB writes: out/memory/shots.jsonl
 *   ... --project <id>                                                       # one project only
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createPrisma, loadEnv } from "@frameloop/db";
import { memorySummary, shotRecords, type HumanRating, type NodeRow, type ShotMemoryRecord } from "@frameloop/shared";

type Prisma = ReturnType<typeof createPrisma>;

export async function loadShotRecords(prisma: Prisma, opts: { projectId?: string; ratings?: boolean } = {}): Promise<ShotMemoryRecord[]> {
  const nodes = await prisma.node.findMany({
    where: { type: { in: ["shot_keyframe", "shot_video"] }, ...(opts.projectId ? { projectId: opts.projectId } : {}) },
    select: {
      id: true, projectId: true, type: true, planKey: true, params: true, modelId: true, outputKey: true, approved: true,
      project: { select: { userId: true } },
      jobs: { select: { id: true, status: true, createdAt: true, outputKey: true, request: true } },
    },
  });
  const ratings = new Map<string, HumanRating>();
  if (opts.ratings !== false) {
    for (const r of await prisma.shotRating.findMany()) ratings.set(r.jobId, { rating: r.rating, note: r.note, by: r.by });
  }
  return nodes.flatMap((n) => {
    const row: NodeRow = {
      id: n.id, projectId: n.projectId, userId: n.project.userId, type: n.type, planKey: n.planKey,
      params: (n.params ?? {}) as Record<string, unknown>, modelId: n.modelId, outputKey: n.outputKey, approved: n.approved,
      takes: n.jobs.map((j) => ({ jobId: j.id, status: j.status, createdAt: j.createdAt, outputKey: j.outputKey, request: (j.request ?? null) as Record<string, unknown> | null })),
    };
    return shotRecords(row, ratings);
  });
}

function toRow(r: ShotMemoryRecord) {
  const json = (v: unknown) => JSON.parse(JSON.stringify(v)) as object;
  return {
    nodeId: r.nodeId, projectId: r.projectId, userId: r.userId, kind: r.kind, planKey: r.planKey, takenAt: r.createdAt,
    spec: json(r.spec), look: json(r.look), prompt: r.prompt, model: r.model, refCount: r.refCount, judge: json(r.judge),
    isCurrent: r.isCurrent, approved: r.approved, superseded: r.superseded, complaint: r.complaint,
    label: r.label, strength: r.strength, why: r.why, outputKey: r.outputKey,
  };
}

export async function saveShotRecords(prisma: Prisma, records: readonly ShotMemoryRecord[]): Promise<number> {
  for (const r of records) {
    const data = toRow(r);
    await prisma.shotMemory.upsert({ where: { jobId: r.jobId }, create: { jobId: r.jobId, ...data }, update: data });
  }
  return records.length;
}

async function main() {
  loadEnv();
  const args = process.argv.slice(2);
  const dry = args.includes("--dry");
  const pi = args.indexOf("--project");
  const projectId = pi >= 0 ? args[pi + 1] : undefined;
  const prisma = createPrisma();
  try {
    // dry runs work before the migration is applied (no ShotRating table yet)
    const records = await loadShotRecords(prisma, { projectId, ratings: !dry });
    const summary = memorySummary(records);
    if (dry) {
      const dir = join(process.cwd(), "..", "..", "out", "memory");
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, "shots.jsonl"), records.map((r) => JSON.stringify(r)).join("\n") + "\n");
      writeFileSync(join(dir, "summary.json"), JSON.stringify({ at: new Date().toISOString(), total: records.length, summary }, null, 2));
      console.log(`dry: ${records.length} records -> out/memory/shots.jsonl`);
    } else {
      console.log(`saved ${await saveShotRecords(prisma, records)} records`);
    }
    console.log(JSON.stringify(summary, null, 1));
  } finally {
    await prisma.$disconnect();
  }
}

if (process.argv[1]?.endsWith("collect.ts")) main().catch((e) => { console.error(`memory collect failed: ${String((e as Error).message).slice(0, 300)}`); process.exit(1); });
