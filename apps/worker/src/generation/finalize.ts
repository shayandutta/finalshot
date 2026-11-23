import { captureCredits, enqueueContinuityJob, outputKey, projectHashes, releaseCredits, type Prisma } from "@frameloop/db";
import type { Deps } from "../deps";
import { publish } from "../events";

type Tx = Prisma.TransactionClient;

/** Lock the job row and return it, or null if it is already finished (makes finalizing idempotent). */
async function lockOpenJob(tx: Tx, jobId: string) {
  await tx.$queryRaw`SELECT id FROM "Job" WHERE id = ${jobId} FOR UPDATE`;
  const job = await tx.job.findUnique({ where: { id: jobId } });
  if (!job || job.status === "succeeded" || job.status === "failed") return null;
  return job;
}

/**
 * Success path, shared by the worker and the sweeper:
 * store output in MinIO -> capture credits -> job succeeded -> node gets the output.
 * The node's outputHash is the hash it had when the job was created. If the node
 * was edited while the job ran, that no longer matches, so the node is stale.
 */
export async function completeJob(deps: Deps, jobId: string, output: { bytes: Buffer; ext: string; contentType: string; costUsd?: number }): Promise<void> {
  const job = await deps.prisma.job.findUniqueOrThrow({ where: { id: jobId } });
  const key = outputKey(job.projectId, job.nodeId, job.id, output.ext);
  await deps.storage.put(key, output.bytes, output.contentType);

  const nodeStatus = await deps.prisma.$transaction(async (tx) => {
    const open = await lockOpenJob(tx, jobId);
    if (!open) return null;

    await captureCredits(tx, { jobId, amount: open.costEstimate });
    await tx.job.update({
      where: { id: jobId },
      data: { status: "succeeded", finishedAt: new Date(), costActual: open.costEstimate, outputKey: key, error: null, costUsd: output.costUsd ?? open.estimateUsd },
    });

    const { hashes } = await projectHashes(tx, open.projectId);
    const status = open.inputHash === hashes.get(open.nodeId) ? ("succeeded" as const) : ("stale" as const);
    const node = await tx.node.update({ where: { id: open.nodeId }, data: { status, outputKey: key, outputHash: open.inputHash } });

    // every finished shot video gets a continuity check (SPEC §6.3), queued in the same transaction
    // (a bridge clip, params.bridge, has no shot plan to check: none)
    if (node.type === "shot_video" && status === "succeeded" && !(node.params as { bridge?: unknown } | null)?.bridge) {
      await enqueueContinuityJob(tx, {
        projectId: open.projectId, nodeId: open.nodeId, inputHash: open.inputHash,
        provider: deps.llm.provider, idempotencyKey: `continuity:${jobId}`,
      });
    }
    return status;
  });

  if (nodeStatus) {
    deps.logger.info({ jobId, nodeId: job.nodeId, projectId: job.projectId, nodeStatus }, "job succeeded");
    await publish(deps.redis, { projectId: job.projectId, nodeId: job.nodeId, jobId, status: nodeStatus, progress: 1 });
  }
}

/** Failure path: release the hold (the user never pays for a failure) and mark job + node failed. */
export async function failJob(deps: Deps, jobId: string, error: string): Promise<void> {
  const job = await deps.prisma.$transaction(async (tx) => {
    const open = await lockOpenJob(tx, jobId);
    if (!open) return null;

    await releaseCredits(tx, { jobId });
    await tx.job.update({ where: { id: jobId }, data: { status: "failed", finishedAt: new Date(), error: fullError(error), costUsd: 0 } }); // failures never count toward spend
    await tx.node.update({ where: { id: open.nodeId }, data: { status: "failed" } });
    return open;
  });

  if (job) {
    deps.logger.warn({ jobId, nodeId: job.nodeId, projectId: job.projectId, error }, "job failed, credits released");
    await publish(deps.redis, { projectId: job.projectId, nodeId: job.nodeId, jobId, status: "failed", message: error.slice(0, 200) });
  }
}

/** Keep a failure's whole text (the cause of a Prisma error is at its END): up to 20k chars, else head + tail. */
export function fullError(error: string): string {
  return error.length <= 20_000 ? error : `${error.slice(0, 4_000)}\n…[${error.length - 20_000} chars cut]…\n${error.slice(-16_000)}`;
}
