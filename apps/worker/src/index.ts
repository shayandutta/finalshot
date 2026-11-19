import { env } from "./env";
import { createPrisma, createStorage } from "@frameloop/db";
import { createNeuronBudget, ProviderRegistry } from "@frameloop/providers";
import { QUEUES } from "@frameloop/shared";
import { Worker } from "bullmq";
import { Redis } from "ioredis";
import { handleAssembly } from "./assembly/processor";
import { handleContinuity } from "./continuity/processor";
import type { Deps } from "./deps";
import { handleGeneration } from "./generation/processor";
import { createWorkerLlm } from "./llm";
import { logger } from "./logger";
import { startRelay } from "./outbox/relay";
import { createQueues } from "./queues";
import { startSweeper } from "./sweeper";

/**
 * Worker process: outbox relay -> BullMQ queues -> generation worker,
 * continuity and assembly workers, plus the sweeper.
 */
async function main() {
  const redis = new Redis(env.REDIS_URL, { maxRetriesPerRequest: null }); // BullMQ requires null
  const prisma = createPrisma();
  const deps: Deps = {
    prisma,
    redis,
    storage: createStorage(env),
    registry: new ProviderRegistry(env.PROVIDER_MODE, {
      cloudflare: {
        accountId: env.CF_ACCOUNT_ID,
        apiToken: env.CF_API_TOKEN,
        model: env.CF_IMAGE_MODEL,
        budget: createNeuronBudget(redis, env.CF_DAILY_NEURON_BUDGET),
      },
    }),
    llm: createWorkerLlm(prisma, env, logger),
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
  // one vision call per shot; low concurrency keeps us under free-tier rate limits
  const continuity = new Worker(QUEUES.continuity, (job, token) => handleContinuity(deps, job, token), {
    connection: redis,
    concurrency: 2,
  });
  continuity.on("error", (err) => logger.error({ err }, "continuity worker error"));
  // ffmpeg re-encodes every shot; one film at a time keeps the laptop responsive
  const assembly = new Worker(QUEUES.assembly, (job, token) => handleAssembly(deps, job, token), { connection: redis, concurrency: 1 });
  assembly.on("error", (err) => logger.error({ err }, "assembly worker error"));

  logger.info({ providerMode: env.PROVIDER_MODE }, "worker ready");

  const shutdown = async () => {
    logger.info("worker shutting down");
    stopRelay();
    stopSweeper();
    await Promise.all([generation.close(), continuity.close(), assembly.close()]);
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
