import { HttpException, HttpStatus, Injectable, UnprocessableEntityException } from "@nestjs/common";
import { BudgetExceededError, budgetHooks, createTransport, LlmClient, LlmOutputError, QuotaExceededError, type LlmErrorEvent } from "@frameloop/llm";
import { env } from "../env";
import { logger } from "../logger";
import { PrismaService } from "../prisma.service";

/**
 * The API's LLM client. Every call is recorded in LlmCall, and a project
 * that reached MAX_LLM_SPEND_USD cannot make more calls (SPEC §6.1).
 */
@Injectable()
export class LlmService {
  readonly client: LlmClient;

  constructor(private readonly prisma: PrismaService) {
    const hooks = budgetHooks(
      {
        spentUsd: async (projectId) => (await this.prisma.db.llmCall.aggregate({ where: { projectId }, _sum: { costUsd: true } }))._sum.costUsd ?? 0,
        record: async (r) => {
          await this.prisma.db.llmCall.create({ data: r });
          logger.info({ projectId: r.projectId, purpose: r.purpose, model: r.model, inTok: r.inputTokens, outTok: r.outputTokens, ok: r.ok }, "llm call");
        },
      },
      env.MAX_LLM_SPEND_USD,
    );
    // every failed call, retries included, with the provider's full error text (key redacted)
    const onError = (e: LlmErrorEvent) => (e.final ? logger.error(e, "llm call failed") : logger.warn(e, "llm call failed, retrying"));
    this.client = new LlmClient(createTransport(env, { onError }), hooks);
  }
}

/** LLM errors -> HTTP: quota 429, budget 402, still-invalid output 422. */
export function llmHttpError(err: unknown): unknown {
  if (err instanceof QuotaExceededError) return new HttpException({ message: err.message, code: "waiting_quota" }, HttpStatus.TOO_MANY_REQUESTS);
  if (err instanceof BudgetExceededError) return new HttpException({ message: err.message }, HttpStatus.PAYMENT_REQUIRED);
  if (err instanceof LlmOutputError) return new UnprocessableEntityException({ message: err.message, errors: err.errors });
  return err;
}
