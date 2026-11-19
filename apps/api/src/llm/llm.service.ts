import { HttpException, HttpStatus, Injectable, UnprocessableEntityException } from "@nestjs/common";
import { BudgetExceededError, FixtureTransport, GeminiTransport, LlmClient, LlmOutputError, QuotaExceededError, type LlmTransport } from "@frameloop/llm";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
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
    this.client = new LlmClient(createTransport(), {
      beforeCall: async ({ projectId }) => {
        if (!projectId) return;
        const spent = await this.prisma.db.llmCall.aggregate({ where: { projectId }, _sum: { costUsd: true } });
        const usd = spent._sum.costUsd ?? 0;
        if (usd >= env.MAX_LLM_SPEND_USD) throw new BudgetExceededError(usd, env.MAX_LLM_SPEND_USD);
      },
      afterCall: async (r) => {
        await this.prisma.db.llmCall.create({ data: r });
        logger.info({ projectId: r.projectId, purpose: r.purpose, model: r.model, inTok: r.inputTokens, outTok: r.outputTokens, ok: r.ok }, "llm call");
      },
    });
  }
}

/** LLM errors -> HTTP: quota 429, budget 402, still-invalid output 422. */
export function llmHttpError(err: unknown): unknown {
  if (err instanceof QuotaExceededError) return new HttpException({ message: err.message, code: "waiting_quota" }, HttpStatus.TOO_MANY_REQUESTS);
  if (err instanceof BudgetExceededError) return new HttpException({ message: err.message }, HttpStatus.PAYMENT_REQUIRED);
  if (err instanceof LlmOutputError) return new UnprocessableEntityException({ message: err.message, errors: err.errors });
  return err;
}

function createTransport(): LlmTransport {
  if (env.LLM_PROVIDER === "gemini") {
    return new GeminiTransport({ apiKey: env.GEMINI_API_KEY, textModel: env.GEMINI_TEXT_MODEL, visionModel: env.GEMINI_VISION_MODEL });
  }
  return new FixtureTransport(findFixtures());
}

/** fixtures/llm lives at the repo root; walk up from wherever the API runs. */
function findFixtures(dir = process.cwd()): string {
  const candidate = join(dir, "fixtures", "llm");
  if (existsSync(candidate)) return candidate;
  const parent = dirname(dir);
  if (parent === dir) throw new Error("fixtures/llm not found (LLM_PROVIDER=fixture)");
  return findFixtures(parent);
}
