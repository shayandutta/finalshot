import type { Prisma } from "@frameloop/db";
import { GPT_IMAGE_INPUT_IMAGE_USD, GPT_IMAGE_USD, gptImageSize, round4, seedanceDims, seedanceUsd, type PlanEstimate, type ShotList } from "@frameloop/shared";

type Db = Prisma.TransactionClient;
export type VideoFamily = "kaggle" | "fal" | "other";

/** Minutes per shot + fixed start-up, when we have no history yet (rough, measured once by hand). */
const DEFAULTS: Record<VideoFamily, { perShot: number; fixed: number }> = {
  kaggle: { perShot: 3.5, fixed: 4 }, // Paratha: 3 smoke clips in ~14 min incl. GPU start-up
  fal: { perShot: 1, fixed: 1 },
  other: { perShot: 0.2, fixed: 0.5 },
};

export function familyOf(modelId: string): VideoFamily {
  return modelId.startsWith("kaggle:") ? "kaggle" : modelId.startsWith("fal:") ? "fal" : "other";
}

/**
 * Minutes for a film of `shots` shots: the median minutes-per-shot of our last 10 finished
 * films on the same video provider family (first job created -> film assembled), else a default.
 */
export async function etaMinutes(db: Db, family: VideoFamily, shots: number): Promise<{ minutes: number; basis: "history" | "default"; runs: number }> {
  const films = await db.job.findMany({
    where: { kind: "assembly", status: "succeeded", finishedAt: { not: null } },
    orderBy: { finishedAt: "desc" }, take: 40, select: { projectId: true, finishedAt: true },
  });
  const perShot: number[] = [];
  for (const f of films) {
    if (perShot.length >= 10) break;
    const videos = await db.job.findMany({ where: { projectId: f.projectId, kind: "generation", node: { type: "shot_video" } }, select: { provider: true, nodeId: true } });
    if (!videos.length || familyOf(videos[0]!.provider) !== family) continue;
    const first = await db.job.findFirst({ where: { projectId: f.projectId }, orderBy: { createdAt: "asc" }, select: { createdAt: true } });
    const wall = (f.finishedAt!.getTime() - first!.createdAt.getTime()) / 60_000;
    const n = new Set(videos.map((v) => v.nodeId)).size; // shots, not attempts
    if (wall > 0) perShot.push(wall / Math.max(1, n));
  }
  if (perShot.length === 0) {
    const d = DEFAULTS[family];
    return { minutes: Math.max(1, Math.round(d.fixed + d.perShot * shots)), basis: "default", runs: 0 };
  }
  const sorted = perShot.sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)]!;
  return { minutes: Math.max(1, Math.round(median * shots)), basis: "history", runs: sorted.length };
}

/** $ before approve, from the plan alone (paid: gpt-image-2 refs + keyframes, Seedance draft per shot). */
export function planUsd(plan: ShotList, aspect: string, paid: { draftModel: string } | null): number {
  if (!paid) return 0;
  const img = GPT_IMAGE_USD[gptImageSize(aspect)] ?? 0.079;
  const refs = (plan.characters.length + plan.locations.length) * img;
  const keyframes = plan.shots.reduce((s, x) => s + img + (x.characterIds.length + (x.locationId ? 1 : 0)) * GPT_IMAGE_INPUT_IMAGE_USD, 0);
  const { width, height } = seedanceDims("480p", aspect);
  const videos = plan.shots.reduce((s, x) => s + seedanceUsd(paid.draftModel, width, height, Math.max(4, x.durationSec)), 0);
  return round4(refs + keyframes + videos);
}

export async function planEstimate(db: Db, plan: ShotList, aspect: string, mode: string, draftModel: string): Promise<PlanEstimate> {
  const paid = mode === "paid";
  const eta = await etaMinutes(db, paid ? "fal" : mode === "free" ? "kaggle" : "other", plan.shots.length);
  return { usd: planUsd(plan, aspect, paid ? { draftModel } : null), free: !paid, ...eta };
}
