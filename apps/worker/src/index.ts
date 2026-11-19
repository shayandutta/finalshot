import { env } from "./env";
import { createPrisma } from "@frameloop/db";
import { Redis } from "ioredis";
import { logger } from "./logger";

/**
 * Worker entry point. In Milestone 0 it only proves it can reach
 * Postgres and Redis. Queues, outbox relay and sweeper arrive in Milestone 3.
 */
async function main() {
  const prisma = createPrisma();
  const redis = new Redis(env.REDIS_URL, { maxRetriesPerRequest: null });

  await prisma.$queryRaw`SELECT 1`;
  await redis.ping();
  logger.info({ providerMode: env.PROVIDER_MODE }, "worker ready");

  const shutdown = async () => {
    logger.info("worker shutting down");
    await Promise.all([prisma.$disconnect(), redis.quit()]);
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

main().catch((err) => {
  logger.error({ err }, "worker failed to start");
  process.exit(1);
});
