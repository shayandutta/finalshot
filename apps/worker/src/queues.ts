import { QUEUES, type QueueName } from "@frameloop/shared";
import { Queue, type JobsOptions } from "bullmq";
import type { Redis } from "ioredis";

/** Retry policy (SPEC §5.7): 3 attempts, exponential backoff, for transient errors. */
export const JOB_OPTIONS: JobsOptions = {
  attempts: 3,
  backoff: { type: "exponential", delay: 5_000 },
  removeOnComplete: 1_000,
  removeOnFail: 1_000,
};

export type Queues = Record<QueueName, Queue>;

export function createQueues(connection: Redis): Queues {
  return {
    generation: new Queue(QUEUES.generation, { connection }),
    continuity: new Queue(QUEUES.continuity, { connection }),
    assembly: new Queue(QUEUES.assembly, { connection }),
    media: new Queue(QUEUES.media, { connection }),
  };
}
