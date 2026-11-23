import { MODAL_IMAGE_MODEL_ID } from "@frameloop/providers";
import type { NodeType, PrismaClient } from "@frameloop/db";

/**
 * Batched keyframes on Modal: the GPU bills every second it's warm, and judging an image takes
 * longer than making one, so a job that judges right after generating keeps the GPU idling.
 * Instead every image job of a group generates its candidate, waits until the others in its
 * group have theirs, then all are judged with the GPU scaled down; only the failures regenerate,
 * together, in one more batch. Groups: references (character sheets, location plates) and keyframes
 * (keyframes need the references first). State lives in job.request.batch, so a job re-enters
 * where it stopped (BullMQ delayed retries; nothing is paid twice).
 */
export interface BatchCandidate { key: string; id: string; costUsd: number | null; outputUrl: string }
export interface BatchState {
  round: 1 | 2; // 1 = first candidate, 2 = the retry after a failed check
  phase: "gen" | "wait" | "judge";
  since: number; // when it started waiting
  candidates: BatchCandidate[];
  gates: any[]; // the round-1 gate result, kept for best-of-2 (JSON)
}

export const BATCH_POLL_MS = 4000;
/** Never wait longer than this for the rest of the batch (a stuck job must not hold the film). */
export const BATCH_MAX_WAIT_MS = 5 * 60_000;
const REFS: NodeType[] = ["character_sheet", "location_ref"];

export const batchedOnModal = (modelId: string) => modelId === MODAL_IMAGE_MODEL_ID;

export const candidateKey = (projectId: string, nodeId: string, jobId: string, n: number) => `projects/${projectId}/candidates/${nodeId}/${jobId}-${n}.png`;

export async function readBatch(prisma: PrismaClient, jobId: string): Promise<BatchState | null> {
  const job = await prisma.job.findUnique({ where: { id: jobId }, select: { request: true } });
  return ((job?.request as { batch?: BatchState } | null)?.batch) ?? null;
}

export async function writeBatch(prisma: PrismaClient, jobId: string, batch: BatchState): Promise<void> {
  const job = await prisma.job.findUniqueOrThrow({ where: { id: jobId }, select: { request: true } });
  await prisma.job.update({ where: { id: jobId }, data: { request: { ...((job.request as object | null) ?? {}), batch: batch as object } } });
}

/**
 * Can this waiting job go on to judging? Yes once no other active Modal image job in its group is
 * still generating (or hasn't started). A retry (round 2) also waits for the others' judging, so
 * every failure of the batch regenerates before the GPU is needed again.
 */
export async function batchReleased(prisma: PrismaClient, job: { id: string; projectId: string; node: { type: string } }, round: 1 | 2): Promise<boolean> {
  const group: NodeType[] = REFS.includes(job.node.type as NodeType) ? REFS : ["shot_keyframe"];
  const others = await prisma.job.findMany({
    // A job whose own parent isn't finished can't generate in this batch, so it must not hold it:
    // a side/back character sheet waits on the front sheet (which is in this same batch, so waiting
    // for it would stall until BATCH_MAX_WAIT_MS), and a continuing keyframe (PHASE 4) waits for the
    // previous shot's VIDEO. Those jobs join a later batch once their parent is done.
    where: { projectId: job.projectId, id: { not: job.id }, kind: "generation", status: { in: ["queued", "running"] }, node: { type: { in: group }, modelId: MODAL_IMAGE_MODEL_ID, inEdges: { none: { from: { status: { not: "succeeded" } } } } } },
    select: { request: true },
  });
  return others.every((o) => {
    const b = (o.request as { batch?: BatchState } | null)?.batch;
    if (!b) return false; // not generated yet
    if (b.phase === "gen") return false;
    return b.phase === "wait" || round === 1; // judging blocks only the retries
  });
}
