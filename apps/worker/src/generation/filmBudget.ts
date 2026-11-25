import type { Deps } from "../deps";

/**
 * The worker's half of the per-film cap (FILM_BUDGET_USD; the API refuses new jobs above it). A RETAKE or a best-of
 * second take is paid too, so it only runs when the film still has room: spent (succeeded jobs' cost, in-flight jobs'
 * estimates) + this job's takes so far + one more take <= the cap. Free / own-credit adapters (no $ estimate) always
 * have room.
 */
export async function filmHasRoom(deps: Pick<Deps, "prisma">, projectId: string, jobId: string, opts: { takeUsd: number; spentThisJobUsd: number; capUsd: number }): Promise<{ ok: boolean; filmUsd: number }> {
  if (opts.takeUsd <= 0) return { ok: true, filmUsd: 0 };
  const [row] = await deps.prisma.$queryRaw<{ spend: number }[]>`
    SELECT COALESCE(SUM(CASE WHEN status = 'succeeded' THEN COALESCE("costUsd", "estimateUsd")
                             WHEN status IN ('queued', 'running', 'waiting_quota') THEN "estimateUsd" ELSE 0 END), 0)::float AS spend
    FROM "Job" WHERE "projectId" = ${projectId} AND id <> ${jobId}`;
  const filmUsd = (row?.spend ?? 0) + opts.spentThisJobUsd + opts.takeUsd;
  return { ok: filmUsd <= opts.capUsd, filmUsd };
}
