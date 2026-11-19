import type { PrismaClient } from "@frameloop/db";
import { budgetHooks, createTransport, LlmClient } from "@frameloop/llm";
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
  return new LlmClient(createTransport(env), hooks);
}
