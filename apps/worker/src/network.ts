import { NetworkDownError, networkPause } from "@frameloop/providers";
import type { Job as BullJob } from "bullmq";
import type { Deps } from "./deps";
import { publish } from "./events";

export const NETWORK_PAUSED_MESSAGE = "Paused: no internet connection. It resumes by itself when the network is back.";

/**
 * The owner (2026-11-22): if DNS drops mid-run, pause and resume, don't fail the job. A NetworkDownError means the
 * request never reached the provider (nothing started or billed). The job is delayed 60 s at a time without
 * using up an attempt, up to NETWORK_PAUSE_MAX_MS (2 h); then it is treated as an ordinary failure.
 * true = paused (the caller throws DelayedError); false = not a network-down error, or paused too long.
 */
export async function pauseForNetwork(deps: Pick<Deps, "prisma" | "redis" | "logger">, bull: BullJob<{ jobId: string; netPausedSince?: number }>, err: unknown, token?: string, now = Date.now()): Promise<boolean> {
  if (!(err instanceof NetworkDownError)) return false;
  const pause = networkPause(bull.data.netPausedSince, now);
  if (!pause) return false;
  await bull.updateData({ ...bull.data, netPausedSince: pause.pausedSince });
  const job = await deps.prisma.job.update({ where: { id: bull.data.jobId }, data: { error: `network down (${err.code}), paused` } });
  deps.logger.warn({ jobId: job.id, code: err.code, pausedMin: Math.round((now - pause.pausedSince) / 60_000) }, "network down: job paused");
  await publish(deps.redis, { projectId: job.projectId, nodeId: job.nodeId, jobId: job.id, status: "running", message: NETWORK_PAUSED_MESSAGE });
  await bull.moveToDelayed(now + pause.delayMs, token);
  return true;
}
