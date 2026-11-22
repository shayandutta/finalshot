import type { PrismaClient } from "@frameloop/db";
import { budgetHooks, createTransport, prismaCallStore, LlmClient, RedisExhaustionStore, type LlmErrorEvent, type RedisLike } from "@frameloop/llm";
import type { Logger } from "pino";

/** Worker LLM client: every call logged to LlmCall, per-project budget enforced. */
/** redis: the shared "model X is out until T" registry (all workers and restarts see it); omitted = in-memory */
export function createWorkerLlm(prisma: PrismaClient, env: Parameters<typeof createTransport>[0] & { MAX_LLM_SPEND_USD: number }, logger: Logger, redis?: RedisLike): LlmClient {
  // every call logged, per-project budget, cached steps, and the daily free-quota guard (90%)
  const hooks = budgetHooks(
    prismaCallStore(prisma as never, (call) => logger.info({ projectId: call.projectId, purpose: call.purpose, model: call.model, ok: call.ok }, "llm call")),
    env.MAX_LLM_SPEND_USD,
    { dailyCallLimit: env.LLM_PROVIDER === "gemini" ? Number(process.env.GEMINI_DAILY_CALLS ?? 500) : undefined },
  );
  // every failed call, retries included, with the provider's full error text (key redacted)
  const onError = (e: LlmErrorEvent) => (e.final ? logger.error(e, "llm call failed") : logger.warn(e, "llm call failed, retrying"));
  return new LlmClient(createTransport(env, { onError, ...(redis ? { store: new RedisExhaustionStore(redis) } : {}) }), hooks);
}
