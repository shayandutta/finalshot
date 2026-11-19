import type { PrismaClient } from "@frameloop/db";
import { budgetHooks, createTransport, LlmClient, type LlmErrorEvent } from "@frameloop/llm";
import type { Logger } from "pino";

/** Worker LLM client: every call logged to LlmCall, per-project budget enforced. */
export function createWorkerLlm(prisma: PrismaClient, env: Parameters<typeof createTransport>[0] & { MAX_LLM_SPEND_USD: number }, logger: Logger): LlmClient {
  const hooks = budgetHooks(
    {
      spentUsd: async (projectId) => (await prisma.llmCall.aggregate({ where: { projectId }, _sum: { costUsd: true } }))._sum.costUsd ?? 0,
      record: async (call) => {
        await prisma.llmCall.create({ data: call });
        logger.info({ projectId: call.projectId, purpose: call.purpose, model: call.model, ok: call.ok }, "llm call");
      },
    },
    env.MAX_LLM_SPEND_USD,
  );
  // every failed call, retries included, with the provider's full error text (key redacted)
  const onError = (e: LlmErrorEvent) => (e.final ? logger.error(e, "llm call failed") : logger.warn(e, "llm call failed, retrying"));
  return new LlmClient(createTransport(env, { onError }), hooks);
}
