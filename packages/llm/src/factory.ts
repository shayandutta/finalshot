import { QuotaExceededError } from "./types";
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
  /** calls made since a time (all models): the daily quota guard */
  callsSince?(since: Date): Promise<number>;
  cacheGet?(key: string): Promise<string | null>;
  cachePut?(key: string, purpose: string, text: string): Promise<void>;
}

/** Gemini's free daily quotas reset at midnight Pacific time. */
export function lastQuotaReset(now = new Date()): Date {
  const pt = new Date(now.toLocaleString("en-US", { timeZone: "America/Los_Angeles" }));
  const offsetMs = now.getTime() - pt.getTime(); // UTC - Pacific (with DST)
  const midnightPt = new Date(pt.getFullYear(), pt.getMonth(), pt.getDate());
  return new Date(midnightPt.getTime() + offsetMs);
}

/** Stop new calls at this share of the free daily quota, so nothing breaks halfway (callers save and resume). */
export const QUOTA_GUARD_SHARE = 0.9;

/**
 * Record every call; refuse new calls once a project reached its budget (SPEC §6.1), and once the
 * day's calls reach QUOTA_GUARD_SHARE of the free daily quota (QuotaExceededError -> the job waits
 * for the reset, golden runs stop and resume).
 */
export function budgetHooks(store: LlmCallStore, maxUsd: number, opts: { dailyCallLimit?: number } = {}): LlmHooks {
  return {
    beforeCall: async ({ projectId }) => {
      if (opts.dailyCallLimit && store.callsSince) {
        const since = lastQuotaReset();
        const used = await store.callsSince(since);
        if (used >= Math.floor(opts.dailyCallLimit * QUOTA_GUARD_SHARE)) {
          const next = since.getTime() + 24 * 3600_000;
          throw new QuotaExceededError(`quota guard: ${used} of ~${opts.dailyCallLimit} free Gemini calls used today (stops at ${Math.round(QUOTA_GUARD_SHARE * 100)}%); resumes after ${new Date(next).toISOString().slice(11, 16)} UTC`, next - Date.now());
        }
      }
      if (!projectId) return;
      const spent = await store.spentUsd(projectId);
      if (spent >= maxUsd) throw new BudgetExceededError(spent, maxUsd);
    },
    afterCall: (call) => store.record(call),
    ...(store.cacheGet ? { cacheGet: store.cacheGet } : {}),
    ...(store.cachePut ? { cachePut: store.cachePut } : {}),
  };
}

/** The LlmCallStore over Prisma, shared by the API, the worker and the evals. */
export function prismaCallStore(prisma: {
  llmCall: { aggregate(a: unknown): Promise<{ _sum: { costUsd: number | null } }>; create(a: unknown): Promise<unknown>; count(a: unknown): Promise<number> };
  llmCache: { findUnique(a: unknown): Promise<{ text: string } | null>; upsert(a: unknown): Promise<unknown> };
}, onRecord?: (call: LlmCallRecord) => void): LlmCallStore {
  return {
    spentUsd: async (projectId) => (await prisma.llmCall.aggregate({ where: { projectId }, _sum: { costUsd: true } }))._sum.costUsd ?? 0,
    record: async (call) => { await prisma.llmCall.create({ data: call }); onRecord?.(call); },
    callsSince: (since) => prisma.llmCall.count({ where: { createdAt: { gte: since }, model: { not: "cache" } } }),
    cacheGet: async (key) => (await prisma.llmCache.findUnique({ where: { key } }))?.text ?? null,
    cachePut: async (key, purpose, text) => { await prisma.llmCache.upsert({ where: { key }, create: { key, purpose, text }, update: {} }); },
  };
}
