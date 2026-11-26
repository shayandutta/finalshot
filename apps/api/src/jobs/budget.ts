import type { Prisma } from "@frameloop/db";
import { usd } from "@frameloop/shared";
import { env } from "../env";
import { SpendCapError } from "../quickstart/askInstead";

/**
 * Hard spend guards (PAID_MODELS.md); a 402 (SpendCapError) that the chat turns into a question (Round 2c): per film (FILM_BUDGET_USD) and per day
 * across all films (DAILY_SPEND_USD). Spend = actual cost of succeeded jobs +
 * estimates of jobs still in flight. Failed jobs never count.
 * Runs inside the job-creating transaction, so jobs created earlier in the same
 * batch already count.
 */
export async function assertBudget(tx: Prisma.TransactionClient, projectId: string, addUsd: number): Promise<void> {
  if (addUsd <= 0) return; // free / mock providers
  const spent = await spendSoFar(tx, projectId);
  const film = spent.project + addUsd;
  const day = spent.day + addUsd;
  if (film > env.FILM_BUDGET_USD) {
    throw new SpendCapError("film", film, env.FILM_BUDGET_USD, `This would bring the film to ~${usd(film)}, over its ${usd(env.FILM_BUDGET_USD)} budget (FILM_BUDGET_USD).`);
  }
  if (day > env.DAILY_SPEND_USD) {
    throw new SpendCapError("day", day, env.DAILY_SPEND_USD, `This would bring today's spend to ~${usd(day)}, over the ${usd(env.DAILY_SPEND_USD)} daily limit (DAILY_SPEND_USD).`);
  }
}

/** $ spent on this film and today (UTC) across all films. */
export async function spendSoFar(tx: Prisma.TransactionClient, projectId: string): Promise<{ project: number; day: number }> {
  const [row] = await tx.$queryRaw<{ project: number; day: number }[]>`
    SELECT
      COALESCE(SUM(CASE WHEN "projectId" = ${projectId} THEN spend END), 0)::float AS project,
      COALESCE(SUM(CASE WHEN "createdAt" >= date_trunc('day', timezone('utc', now())) THEN spend END), 0)::float AS day
    FROM (
      SELECT "projectId", "createdAt",
        CASE WHEN status = 'succeeded' THEN COALESCE("costUsd", "estimateUsd")
             WHEN status IN ('queued', 'running', 'waiting_quota') THEN "estimateUsd"
             ELSE 0 END AS spend
      FROM "Job"
    ) j`;
  return { project: row?.project ?? 0, day: row?.day ?? 0 };
}
