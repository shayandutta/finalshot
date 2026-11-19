import { projectChannel, type ProgressEvent } from "@frameloop/shared";
import type { Redis } from "ioredis";

/** Fire-and-forget progress event on Redis pub/sub (SPEC §5.8). */
export async function publish(redis: Redis, event: ProgressEvent): Promise<void> {
  await redis.publish(projectChannel(event.projectId), JSON.stringify(event));
}
