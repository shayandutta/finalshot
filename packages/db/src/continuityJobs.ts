import type { Prisma } from "../generated/client";

/**
 * Queue a continuity check for a finished shot video (SPEC §6.3): job row +
 * outbox row in the caller's transaction. No credits: the judge runs on the
 * free LLM tier. The key makes it idempotent per trigger.
 */
export async function enqueueContinuityJob(
  tx: Prisma.TransactionClient,
  args: { projectId: string; nodeId: string; inputHash: string; provider: string; idempotencyKey: string },
): Promise<string> {
  const existing = await tx.job.findUnique({ where: { idempotencyKey: args.idempotencyKey } });
  if (existing) return existing.id;

  const job = await tx.job.create({
    data: {
      projectId: args.projectId,
      nodeId: args.nodeId,
      kind: "continuity",
      provider: args.provider,
      costEstimate: 0,
      inputHash: args.inputHash,
      idempotencyKey: args.idempotencyKey,
    },
  });
  await tx.outbox.create({ data: { jobId: job.id, queue: "continuity", payload: { jobId: job.id } } });
  return job.id;
}
