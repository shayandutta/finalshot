import type { Prisma } from "../generated/client";

/**
 * Credits ledger (SPEC §5.6). Append-only: we only ever INSERT entries.
 *
 *   available = grants - captures - active holds
 *
 * A hold is "active" until a capture or release entry exists for the same job.
 * Every function takes a transaction client, so the caller can put the hold in
 * the same transaction as the job + outbox rows (all-or-nothing).
 */

type Tx = Prisma.TransactionClient;

export class InsufficientCreditsError extends Error {
  constructor(
    readonly available: number,
    readonly needed: number,
  ) {
    super(`not enough credits: ${needed} needed, ${available} available`);
    this.name = "InsufficientCreditsError";
  }
}

export async function availableCredits(tx: Tx, userId: string): Promise<number> {
  const rows = await tx.$queryRaw<{ available: bigint }[]>`
    SELECT
      COALESCE(SUM(e.amount) FILTER (WHERE e.type = 'grant'), 0)
      - COALESCE(SUM(e.amount) FILTER (WHERE e.type = 'capture'), 0)
      - COALESCE(SUM(e.amount) FILTER (
          WHERE e.type = 'hold' AND NOT EXISTS (
            SELECT 1 FROM "CreditEntry" s
            WHERE s."jobId" = e."jobId" AND s.type IN ('capture', 'release')
          )
        ), 0) AS available
    FROM "CreditEntry" e
    WHERE e."userId" = ${userId}`;
  return Number(rows[0]?.available ?? 0);
}

/**
 * Reserve credits for a job. Locks the user row first, so two concurrent
 * holds cannot both see the same balance and overdraw it.
 */
export async function holdCredits(tx: Tx, args: { userId: string; jobId: string; amount: number }): Promise<void> {
  await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${args.userId} FOR UPDATE`;
  const available = await availableCredits(tx, args.userId);
  if (available < args.amount) throw new InsufficientCreditsError(available, args.amount);

  await tx.creditEntry.create({
    data: { userId: args.userId, jobId: args.jobId, type: "hold", amount: args.amount, idempotencyKey: `hold:${args.jobId}` },
  });
}

/** Job succeeded: charge it. Idempotent; a no-op if the job is already settled. */
export function captureCredits(tx: Tx, args: { jobId: string; amount: number }) {
  return settle(tx, args.jobId, "capture", args.amount);
}

/** Job failed: give the held credits back. Idempotent; a no-op if already settled. */
export function releaseCredits(tx: Tx, args: { jobId: string }) {
  return settle(tx, args.jobId, "release");
}

/**
 * Close a hold exactly once. The job row lock makes a capture and a release
 * racing each other run one after the other; whichever is second sees the
 * first entry and does nothing. The user never pays for a failed job.
 */
async function settle(tx: Tx, jobId: string, type: "capture" | "release", amount?: number): Promise<"settled" | "already-settled" | "no-hold"> {
  await tx.$queryRaw`SELECT id FROM "Job" WHERE id = ${jobId} FOR UPDATE`;

  const entries = await tx.creditEntry.findMany({ where: { jobId } });
  const hold = entries.find((e) => e.type === "hold");
  if (!hold) return "no-hold";
  if (entries.some((e) => e.type === "capture" || e.type === "release")) return "already-settled";

  await tx.creditEntry.create({
    data: { userId: hold.userId, jobId, type, amount: amount ?? hold.amount, idempotencyKey: `${type}:${jobId}` },
  });
  return "settled";
}

/** For GET /credits. */
export async function creditSummary(tx: Tx, userId: string, recent = 20) {
  const [available, entries] = await Promise.all([
    availableCredits(tx, userId),
    tx.creditEntry.findMany({ where: { userId }, orderBy: { createdAt: "desc" }, take: recent }),
  ]);
  return { available, entries };
}
