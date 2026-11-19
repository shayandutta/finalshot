import { recordPipelineEvent, SHOWCASE_CHANNEL, type PrismaClient } from "@frameloop/db";
import { projectChannel, type ProgressEvent } from "@frameloop/shared";
import type { Redis } from "ioredis";

let prismaForEvents: PrismaClient | null = null;
/** Called once at startup: lets publish() also persist pipeline events (Milestone 15). */
export function recordEventsWith(prisma: PrismaClient) {
  prismaForEvents = prisma;
}

/**
 * Progress event on Redis pub/sub (SPEC §5.8). When the project has an active
 * run, it is also stored as a PipelineEvent; showcase runs ping the public stream.
 * Recording is best effort: it never fails the job that published.
 */
export async function publish(redis: Redis, event: ProgressEvent): Promise<void> {
  await redis.publish(projectChannel(event.projectId), JSON.stringify(event));
  if (!prismaForEvents) return;
  try {
    const rec = await recordPipelineEvent(prismaForEvents, { projectId: event.projectId, nodeId: event.nodeId, status: event.status, message: event.message, continuity: event.continuity });
    if (rec?.showcase) await redis.publish(SHOWCASE_CHANNEL, JSON.stringify({ projectId: event.projectId, runId: rec.row.runId, eventId: rec.row.id }));
  } catch {
    /* pipeline history is best effort */
  }
}
