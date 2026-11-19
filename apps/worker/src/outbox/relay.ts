import type { PrismaClient } from "@frameloop/db";
import type { Logger } from "pino";
import { JOB_OPTIONS } from "../queues";

/** The only part of a BullMQ Queue the relay uses (so tests can pass a fake). */
export interface QueueLike {
  add(name: string, data: unknown, opts: { jobId: string }): Promise<unknown>;
}

interface OutboxRow {
  id: string;
  jobId: string;
  queue: string;
  payload: unknown;
}

/**
 * Transactional outbox relay (SPEC §5.7). The API never talks to Redis when
 * creating a job: it writes a job row + an outbox row in one DB transaction.
 * This moves pending outbox rows into BullMQ.
 *
 * - FOR UPDATE SKIP LOCKED: several relays can run at once; each row is
 *   claimed by exactly one of them, the others skip it instead of waiting.
 * - BullMQ jobId = DB job id: if we crash after `add` but before marking the
 *   row sent, the next run adds it again and BullMQ ignores the duplicate.
 */
export async function relayOnce(prisma: PrismaClient, queues: Record<string, QueueLike>, batchSize = 50): Promise<number> {
  return prisma.$transaction(async (tx) => {
    const rows = await tx.$queryRaw<OutboxRow[]>`
      SELECT id, "jobId", queue, payload FROM "Outbox"
      WHERE status = 'pending'
      ORDER BY "createdAt"
      LIMIT ${batchSize}
      FOR UPDATE SKIP LOCKED`;

    for (const row of rows) {
      const queue = queues[row.queue];
      if (!queue) throw new Error(`outbox row ${row.id} names unknown queue "${row.queue}"`);
      await queue.add(row.queue, row.payload, { ...JOB_OPTIONS, jobId: row.jobId });
    }

    if (rows.length > 0) {
      await tx.outbox.updateMany({
        where: { id: { in: rows.map((r) => r.id) } },
        data: { status: "sent", sentAt: new Date() },
      });
    }
    return rows.length;
  });
}

/** Poll the outbox forever. Returns a stop function for shutdown. */
export function startRelay(prisma: PrismaClient, queues: Record<string, QueueLike>, logger: Logger, intervalMs = 500): () => void {
  let stopped = false;
  const tick = async () => {
    if (stopped) return;
    try {
      const moved = await relayOnce(prisma, queues);
      if (moved > 0) logger.debug({ moved }, "outbox relayed");
    } catch (err) {
      logger.error({ err }, "outbox relay failed");
    }
    setTimeout(tick, intervalMs);
  };
  void tick();
  return () => {
    stopped = true;
  };
}
