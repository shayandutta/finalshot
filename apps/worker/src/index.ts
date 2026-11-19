import { env } from "./env";
import { createPrisma, createStorage } from "@frameloop/db";
import { ProviderRegistry } from "@frameloop/providers";
import { QUEUES } from "@frameloop/shared";
import { Worker } from "bullmq";
import { Redis } from "ioredis";
import type { Deps } from "./deps";
import { handleGeneration } from "./generation/processor";
import { logger } from "./logger";
import { startRelay } from "./outbox/relay";
import { createQueues } from "./queues";
import { startSweeper } from "./sweeper";

/**
 * Worker process: outbox relay -> BullMQ queues -> generation worker,
 * plus the sweeper. Continuity and assembly workers arrive in Milestones 6 and 8.
 */
async function main() {
  const redis = new Redis(env.REDIS_URL, { maxRetriesPerRequest: null }); // BullMQ requires null
  const deps: Deps = {
    prisma: createPrisma(),
    redis,
    storage: createStorage(env),
    registry: new ProviderRegistry(env.PROVIDER_MODE),
    logger,
  };
  await deps.prisma.$queryRaw`SELECT 1`;

  const queues = createQueues(redis);
  const stopRelay = startRelay(deps.prisma, queues, logger);
  const stopSweeper = startSweeper(deps);
  const generation = new Worker(QUEUES.generation, (job, token) => handleGeneration(deps, job, token), {
    connection: redis,
    concurrency: 4,
  });
  generation.on("error", (err) => logger.error({ err }, "generation worker error"));

  logger.info({ providerMode: env.PROVIDER_MODE }, "worker ready");

  const shutdown = async () => {
    logger.info("worker shutting down");
    stopRelay();
    stopSweeper();
    await generation.close();
    await Promise.all(Object.values(queues).map((q) => q.close()));
    await Promise.all([deps.prisma.$disconnect(), redis.quit()]);
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

main().catch((err) => {
  logger.error({ err }, "worker failed to start");
  process.exit(1);
});
