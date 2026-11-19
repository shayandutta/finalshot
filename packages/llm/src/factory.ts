import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { FixtureTransport } from "./fixture";
import { GeminiTransport } from "./gemini";
import { BudgetExceededError, type LlmErrorEvent, type LlmTransport } from "./types";
import type { LlmCallRecord, LlmHooks } from "./client";

export interface LlmConfig {
  LLM_PROVIDER: "gemini" | "fixture";
  GEMINI_API_KEY: string;
  GEMINI_TEXT_MODEL: string;
  GEMINI_VISION_MODEL: string;
  JUDGE_ON_QUOTA?: "fallback" | "wait";
  GEMINI_JUDGE_FALLBACK_MODEL?: string;
}

/** Same choice in the API and the worker: Gemini, or saved fixtures (zero calls). */
export function createTransport(cfg: LlmConfig, opts: { onError?: (e: LlmErrorEvent) => void } = {}): LlmTransport {
  if (cfg.LLM_PROVIDER === "gemini") {
    return new GeminiTransport({ apiKey: cfg.GEMINI_API_KEY, textModel: cfg.GEMINI_TEXT_MODEL, visionModel: cfg.GEMINI_VISION_MODEL, onError: opts.onError,
      judgeOnQuota: cfg.JUDGE_ON_QUOTA ?? "fallback", judgeFallbackModel: cfg.GEMINI_JUDGE_FALLBACK_MODEL || cfg.GEMINI_TEXT_MODEL });
  }
  return new FixtureTransport(findFixtures());
}

/** fixtures/llm lives at the repo root; walk up from wherever the process runs. */
export function findFixtures(dir = process.cwd()): string {
  const candidate = join(dir, "fixtures", "llm");
  if (existsSync(candidate)) return candidate;
  const parent = dirname(dir);
  if (parent === dir) throw new Error("fixtures/llm not found (LLM_PROVIDER=fixture)");
  return findFixtures(parent);
}

/** Where calls are recorded. The API and the worker implement it with Prisma. */
export interface LlmCallStore {
  spentUsd(projectId: string): Promise<number>;
  record(call: LlmCallRecord): Promise<void>;
}

/** Record every call; refuse new calls once a project reached its budget (SPEC §6.1). */
export function budgetHooks(store: LlmCallStore, maxUsd: number): LlmHooks {
  return {
    beforeCall: async ({ projectId }) => {
      if (!projectId) return;
      const spent = await store.spentUsd(projectId);
      if (spent >= maxUsd) throw new BudgetExceededError(spent, maxUsd);
    },
    afterCall: (call) => store.record(call),
  };
}
