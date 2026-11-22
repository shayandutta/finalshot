import { HttpException, HttpStatus, Injectable, UnprocessableEntityException } from "@nestjs/common";
import { BudgetExceededError, budgetHooks, prismaCallStore, createTransport, LlmClient, LlmOutputError, QuotaExceededError, RedisExhaustionStore, type LlmErrorEvent } from "@frameloop/llm";
import { Redis } from "ioredis";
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
  /** planning on Claude (story, script, shot list, ref selector; judging stays on Gemini): only with ANTHROPIC_API_KEY */
  readonly claude: LlmClient | null;

  constructor(private readonly prisma: PrismaService) {
    // every call logged, per-project budget, cached steps, and the daily free-quota guard (90%)
    const hooks = budgetHooks(
      prismaCallStore(this.prisma.db as never, (r) => logger.info({ projectId: r.projectId, purpose: r.purpose, model: r.model, inTok: r.inputTokens, outTok: r.outputTokens, ok: r.ok }, "llm call")),
      env.MAX_LLM_SPEND_USD,
      { dailyCallLimit: env.LLM_PROVIDER === "gemini" ? Number(process.env.GEMINI_DAILY_CALLS ?? 500) : undefined },
    );
    // every failed call, retries included, with the provider's full error text (key redacted)
    const onError = (e: LlmErrorEvent) => (e.final ? logger.error(e, "llm call failed") : logger.warn(e, "llm call failed, retrying"));
    // the shared "model X is out until T" registry: the same Redis keys the worker uses
    const store = new RedisExhaustionStore(new Redis(env.REDIS_URL, { maxRetriesPerRequest: 2, lazyConnect: false }));
    this.client = new LlmClient(createTransport(env, { onError, store }), hooks);
    // the key is read by the Anthropic SDK from the environment; it is never logged
    this.claude = env.LLM_PROVIDER === "gemini" && process.env.ANTHROPIC_API_KEY
      ? new LlmClient(createTransport({ ...env, LLM_PLANNER: "claude", CLAUDE_PLANNER_MODEL: process.env.CLAUDE_PLANNER_MODEL, CLAUDE_MAX_USD: Number(process.env.CLAUDE_MAX_USD ?? 8) }, { onError, store }), hooks)
      : null;
  }
}

/** LLM errors -> HTTP: quota 429, budget 402, still-invalid output 422. */
export function llmHttpError(err: unknown): unknown {
  if (err instanceof QuotaExceededError) return new HttpException({ message: err.message, code: "waiting_quota" }, HttpStatus.TOO_MANY_REQUESTS);
  if (err instanceof BudgetExceededError) return new HttpException({ message: err.message }, HttpStatus.PAYMENT_REQUIRED);
  if (err instanceof LlmOutputError) return new UnprocessableEntityException({ message: err.message, errors: err.errors });
  return err;
}
