/**
 * GAPS_1126 #2: Seedance's returned last frame (return_last_frame) is stored with the take
 * (job.request.returnedLastFrame.key) and the NEXT shot may continue from it, only when the plan says that shot picks up
 * the same action in the same place (chainDecision: continues, same location, no time jump, no planned transition other
 * than a cut, no light change, no real footage). Never across a deliberate change.
 *
 * How the next shot uses it depends on what its model takes (fal llms.txt pages, read 2026-11-26):
 * - Seedance reference-to-video: an extra reference image just before the keyframe (@Image legend names it); the
 *   approved keyframe stays the planned first frame;
 * - Seedance / Kling image-to-video (one start image, no extra reference images): it becomes the start image ONLY when
 *   the shot keeps the previous camera set-up (same size + angle): then the previous last frame IS this shot's opening
 *   view. A new set-up keeps the approved keyframe as the first frame (a cut on action) and the frame is not used.
 * - MiniMax H3 (fal:h3, 2026-11-29): r2v takes extra reference images (like Seedance reference-to-video), Turbo i2v one
 *   start image (like Kling). H3 returns no last frame: the frame is always cut from the clip (ffmpeg).
 * The approved storyboard stays the plan: the keyframe node is never changed; the job records the chained frame
 * (from which shot, job and take, how it was used) or why it was not used.
 * Plan + graph derived at job time, never a node param (params are hashed: old films keep their hashes).
 */
import { chainDecision, type ShotList } from "@frameloop/shared";
import { SeedanceAdapter, KlingAdapter, FalMixAdapter, FalH3Adapter, H3Adapter, type ProviderAdapter } from "@frameloop/providers";
import type { Deps } from "../deps";
import { clipFrameAt } from "../media/frames";

const IN_FLIGHT = new Set(["queued", "running", "waiting_quota"]);

export type ChainUse = "reference image" | "start image";
export type ChainRecord = { fromShotId: string; fromNodeId?: string; fromJobId?: string; source?: "seedance return_last_frame" | "clip last frame (ffmpeg)"; use?: ChainUse; notUsed?: string };

export type FalClipTarget = SeedanceAdapter | KlingAdapter | H3Adapter;

/** The fal adapter that will really make this clip (fal:mix / fal:h3 pick per shot), or undefined for every other route. */
export function falTarget(adapter: ProviderAdapter, params: Record<string, unknown>): FalClipTarget | undefined {
  const a = adapter instanceof FalMixAdapter || adapter instanceof FalH3Adapter ? adapter.pick({ params }) : adapter;
  return a instanceof SeedanceAdapter || a instanceof KlingAdapter || a instanceof H3Adapter ? a : undefined;
}

/** Does this target take extra reference images (people / products / place, a chained frame) besides the keyframe? */
export const takesReferenceImages = (t: FalClipTarget | undefined): t is SeedanceAdapter | H3Adapter => (t instanceof SeedanceAdapter || t instanceof H3Adapter) && t.reference;

export async function planOf(deps: Pick<Deps, "prisma">, projectId: string): Promise<Pick<ShotList, "shots"> | undefined> {
  const s = await deps.prisma.quickstartSession.findFirst({ where: { projectId }, orderBy: { createdAt: "desc" }, select: { plan: true } });
  const plan = s?.plan as Pick<ShotList, "shots"> | null | undefined;
  return plan && Array.isArray(plan.shots) ? plan : undefined;
}

/** Should this clip ask its model for the last frame? (Seedance image-to-video: only when the next shot continues it.) */
export async function nextShotContinues(deps: Pick<Deps, "prisma">, node: { projectId: string; planKey: string | null }): Promise<boolean> {
  if (!node.planKey) return false;
  const plan = await planOf(deps, node.projectId);
  if (!plan) return false;
  const order = [...plan.shots].sort((a, b) => a.order - b.order);
  const next = order[order.findIndex((s) => s.id === node.planKey) + 1];
  if (!next) return false;
  const d = chainDecision(plan, next.id);
  return "sameSetup" in d && d.prevId === node.planKey;
}

/**
 * The previous shot's last frame for this clip: "wait" while the previous clip is still being made (a soft
 * dependency: no graph edge, so no hash change), "use" with the frame and how, or "skip" with the record of why.
 * Only for fal targets (Seedance / Kling); every other route returns undefined (unchanged behaviour).
 */
export async function chainedFrame(deps: Pick<Deps, "prisma" | "storage">, node: { id: string; projectId: string; planKey: string | null; type: string; params: unknown }, target: FalClipTarget | undefined): Promise<
  | { kind: "wait"; prevNodeId: string }
  | { kind: "use"; png: Buffer; use: ChainUse; record: ChainRecord }
  | { kind: "skip"; record?: ChainRecord }
  | undefined> {
  if (!target || node.type !== "shot_video" || !node.planKey || (node.params as { bridge?: unknown } | null)?.bridge) return undefined;
  const plan = await planOf(deps, node.projectId);
  if (!plan) return undefined;
  const d = chainDecision(plan, node.planKey);
  const continues = !!plan.shots.find((s) => s.id === node.planKey)?.continues;
  if (!("sameSetup" in d)) return { kind: "skip", ...(continues && d.prevId ? { record: { fromShotId: d.prevId, notUsed: d.reason } } : {}) };
  const reference = takesReferenceImages(target);
  const base: ChainRecord = { fromShotId: d.prevId };
  if (!reference && !d.sameSetup) return { kind: "skip", record: { ...base, notUsed: "a new camera set-up (cut on action): the approved keyframe stays the first frame; this model takes no extra reference image" } };
  const prev = await deps.prisma.node.findFirst({ where: { projectId: node.projectId, type: "shot_video", planKey: d.prevId }, select: { id: true, status: true, outputKey: true } });
  if (!prev) return { kind: "skip", record: { ...base, notUsed: "the previous shot has no clip node" } };
  if (IN_FLIGHT.has(prev.status)) return { kind: "wait", prevNodeId: prev.id };
  if (prev.status !== "succeeded" || !prev.outputKey) return { kind: "skip", record: { ...base, fromNodeId: prev.id, notUsed: `the previous clip is ${prev.status}` } };
  const job = await deps.prisma.job.findFirst({ where: { nodeId: prev.id, status: "succeeded", outputKey: prev.outputKey }, orderBy: { finishedAt: "desc" }, select: { id: true, request: true } });
  const key = (job?.request as { returnedLastFrame?: { key?: string } } | null)?.returnedLastFrame?.key;
  const png = key ? await deps.storage.get(key) : await clipFrameAt(await deps.storage.get(prev.outputKey), "last");
  const use: ChainUse = reference ? "reference image" : "start image";
  return { kind: "use", png, use, record: { ...base, fromNodeId: prev.id, ...(job ? { fromJobId: job.id } : {}), source: key ? "seedance return_last_frame" : "clip last frame (ffmpeg)", use } };
}
