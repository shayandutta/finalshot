import { PermanentError } from "@frameloop/providers";
import { DelayedError, type Job as BullJob } from "bullmq";
import type { Deps } from "../deps";
import { publish } from "../events";
import { completeJob, failJob } from "./finalize";
import { fetchOutput, pollUntilDone } from "./poll";
import { buildGenInput } from "./prompt";

const PARENT_WAIT_MS = 2_000;
const MAX_PARENT_WAIT_MS = 30 * 60_000;
const IN_FLIGHT = new Set(["queued", "running", "waiting_quota"]);

/**
 * Generation worker body (SPEC §5.7):
 * load node + parent outputs -> pick adapter -> submit -> poll -> download into MinIO
 * -> outputHash -> capture credits. Errors are classified by the caller (handleGeneration).
 */
export async function processGeneration(deps: Deps, bull: BullJob<{ jobId: string }>, token?: string): Promise<void> {
  const { prisma } = deps;
  const job = await prisma.job.findUnique({ where: { id: bull.data.jobId }, include: { node: true } });
  if (!job || job.status === "succeeded" || job.status === "failed") return; // already handled

  const log = deps.logger.child({ jobId: job.id, nodeId: job.nodeId, projectId: job.projectId });
  const parents = (await prisma.edge.findMany({ where: { toNodeId: job.nodeId }, include: { from: true } })).map((e) => e.from);

  // Parents first. A parent that is still generating: wait (re-check in 2s).
  // A parent that is not generating and has no valid output: this job cannot run.
  const pending = parents.filter((p) => p.status !== "succeeded");
  if (pending.length > 0) {
    const blocked = pending.find((p) => !IN_FLIGHT.has(p.status));
    if (blocked) throw new PermanentError(`input ${blocked.type} ${blocked.id} is ${blocked.status}, not generated`);
    if (Date.now() - job.createdAt.getTime() > MAX_PARENT_WAIT_MS) throw new PermanentError("waited too long for inputs");
    await bull.moveToDelayed(Date.now() + PARENT_WAIT_MS, token);
    throw new DelayedError(); // tells BullMQ "moved to delayed", not a failure
  }

  const adapter = deps.registry.get(job.node.modelId);
  await prisma.job.update({ where: { id: job.id }, data: { status: "running", startedAt: job.startedAt ?? new Date(), attempts: { increment: 1 } } });
  await prisma.node.update({ where: { id: job.nodeId }, data: { status: "running" } });
  await publish(deps.redis, { projectId: job.projectId, nodeId: job.nodeId, jobId: job.id, status: "running", progress: 0 });

  // On a retry the provider job may already exist: poll it again instead of paying twice.
  let providerJobId = job.providerJobId;
  if (!providerJobId) {
    const refs = await Promise.all(parents.filter((p) => p.outputKey && p.outputKey.endsWith(".png")).map((p) => deps.storage.get(p.outputKey!)));
    const input = buildGenInput(job.node, parents, refs);
    ({ providerJobId } = await adapter.submit(input));
    await prisma.job.update({ where: { id: job.id }, data: { providerJobId } });
    log.info({ providerJobId, adapter: adapter.id }, "submitted to provider");
  }

  const status = await pollUntilDone(adapter, providerJobId);
  if (status.state === "failed") throw new PermanentError(status.error ?? "provider reported failure");
  if (!status.outputUrl) throw new PermanentError("provider succeeded without an output URL");

  const bytes = await fetchOutput(status.outputUrl);
  const video = adapter.capabilities.kind === "video";
  await completeJob(deps, job.id, { bytes, ext: video ? "mp4" : "png", contentType: video ? "video/mp4" : "image/png" });
  // Milestone 6: shot_video successes enqueue a continuity job here.
}

/**
 * Wraps processGeneration with the retry rules:
 * permanent error, or transient error on the last attempt -> failed + credits released.
 * transient error with attempts left -> rethrow so BullMQ retries with backoff.
 */
export async function handleGeneration(deps: Deps, bull: BullJob<{ jobId: string }>, token?: string): Promise<void> {
  try {
    await processGeneration(deps, bull, token);
  } catch (err) {
    if (err instanceof DelayedError) throw err;
    const message = (err as Error).message;
    const lastAttempt = bull.attemptsMade + 1 >= (bull.opts.attempts ?? 1);
    if (err instanceof PermanentError || lastAttempt) {
      await failJob(deps, bull.data.jobId, message);
      return;
    }
    deps.logger.warn({ jobId: bull.data.jobId, err: message, attempt: bull.attemptsMade + 1 }, "transient error, will retry");
    throw err;
  }
}
