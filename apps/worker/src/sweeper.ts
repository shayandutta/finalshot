import { ProviderStatusSchema, type ProviderStatus } from "@frameloop/providers";
import type { Deps } from "./deps";
import { completeJob, failJob } from "./generation/finalize";
import { fetchOutput } from "./generation/poll";

const STUCK_AFTER_MS = 15 * 60_000;

/**
 * Sweeper (SPEC §5.7): jobs "running" for over 15 minutes (e.g. the worker
 * died mid-poll) are re-polled. Provider says failed or does not know the
 * job -> failed + credits released. Provider says done -> finish it normally.
 */
export async function sweepOnce(deps: Deps): Promise<number> {
  const stuck = await deps.prisma.job.findMany({
    where: { kind: "generation", status: "running", startedAt: { lt: new Date(Date.now() - STUCK_AFTER_MS) } },
    include: { node: true },
  });

  for (const job of stuck) {
    const log = deps.logger.child({ jobId: job.id, nodeId: job.nodeId, projectId: job.projectId });
    // Kaggle runs take tens of minutes and are tracked by the Kaggle batcher, never by the sweeper
    // a model this worker doesn't know belongs to a worker in another mode: leave it alone
    if (!deps.registry.has(job.node.modelId)) continue;
    if (deps.registry.get(job.node.modelId).capabilities.batch) continue;
    if (!job.providerJobId) {
      await failJob(deps, job.id, "stuck job was never submitted to a provider");
      continue;
    }
    const adapter = deps.registry.get(job.node.modelId);
    let status: ProviderStatus;
    try {
      status = ProviderStatusSchema.parse(await adapter.getStatus(job.providerJobId));
    } catch (err) {
      status = { state: "failed", error: `provider status unknown: ${(err as Error).message}` };
    }

    if (status.state === "failed") {
      await failJob(deps, job.id, status.error ?? "provider failed");
    } else if (status.state === "succeeded" && status.outputUrl) {
      const video = adapter.capabilities.kind === "video";
      const bytes = await fetchOutput(status.outputUrl);
      await completeJob(deps, job.id, { bytes, ext: video ? "mp4" : "png", contentType: video ? "video/mp4" : "image/png" });
    } else {
      log.info({ state: status.state }, "sweeper: provider still working");
    }
  }
  return stuck.length;
}

export function startSweeper(deps: Deps, intervalMs = 60_000): () => void {
  const timer = setInterval(() => {
    sweepOnce(deps).catch((err) => deps.logger.error({ err }, "sweeper failed"));
  }, intervalMs);
  return () => clearInterval(timer);
}
