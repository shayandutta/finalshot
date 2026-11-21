import { QuotaExceededError } from "./types";
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { CLAUDE_PLANNING_PURPOSES, ClaudeTransport, RoutedTransport, type ClaudeSpend } from "./claude";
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
  /** "claude": story, script, shot list and reference selector go to Claude (ANTHROPIC_API_KEY from the env) */
  LLM_PLANNER?: "gemini" | "claude";
  CLAUDE_PLANNER_MODEL?: string;
  /** hard cap on all Claude spend in the ledger ($) */
  CLAUDE_MAX_USD?: number;
}

/** Same choice in the API and the worker: Gemini, or saved fixtures (zero calls). */
export function createTransport(cfg: LlmConfig, opts: { onError?: (e: LlmErrorEvent) => void } = {}): LlmTransport {
  if (cfg.LLM_PROVIDER === "gemini") {
    const gemini = new GeminiTransport({ apiKey: cfg.GEMINI_API_KEY, textModel: cfg.GEMINI_TEXT_MODEL, visionModel: cfg.GEMINI_VISION_MODEL, onError: opts.onError,
      judgeOnQuota: cfg.JUDGE_ON_QUOTA ?? "fallback", judgeFallbackModel: cfg.GEMINI_JUDGE_FALLBACK_MODEL || cfg.GEMINI_TEXT_MODEL });
    if (cfg.LLM_PLANNER !== "claude") return gemini;
    // planning on Claude, judging stays on Gemini; every Claude call is written to the spend ledger
    const claude = new ClaudeTransport({
      model: cfg.CLAUDE_PLANNER_MODEL || "claude-sonnet-5-5",
      onSpend: appendClaudeSpend,
      capUsd: cfg.CLAUDE_MAX_USD ?? 5,
      spentUsd: claudeSpentUsd,
    });
    return new RoutedTransport(gemini, Object.fromEntries(CLAUDE_PLANNING_PURPOSES.map((p) => [p, claude])));
  }
  return new FixtureTransport(findFixtures());
}

/** The repo's spend ledger (out/spend/ledger.jsonl at the repo root, next to pnpm-workspace.yaml). */
export function ledgerPath(dir = process.cwd()): string {
  if (existsSync(join(dir, "pnpm-workspace.yaml"))) return join(dir, "out", "spend", "ledger.jsonl");
  const parent = dirname(dir);
  if (parent === dir) throw new Error("repo root (pnpm-workspace.yaml) not found for the spend ledger");
  return ledgerPath(parent);
}

/** One ledger line per Claude call: tokens and $ from the API's usage (CLAUDE.md spend ledger). */
export function appendClaudeSpend(s: ClaudeSpend, file = ledgerPath()): void {
  mkdirSync(dirname(file), { recursive: true });
  appendFileSync(file, JSON.stringify({
    time: new Date().toISOString(), app: "anthropic", item: `${s.purpose} (${s.model})`, guardUsd: null, jobUsd: Math.round(s.costUsd * 1e6) / 1e6,
    source: "Claude API usage", tokens: { input: s.inputTokens, output: s.outputTokens, cacheRead: s.cacheReadTokens, cacheWrite: s.cacheWriteTokens }, schemaFallback: s.schemaFallback,
  }) + "\n");
}

/** All Claude $ so far, from the ledger (the cap is checked against this before every call). */
export function claudeSpentUsd(file = ledgerPath()): number {
  if (!existsSync(file)) return 0;
  return readFileSync(file, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as { app?: string; jobUsd?: number | null })
    .filter((r) => r.app === "anthropic").reduce((sum, r) => sum + (r.jobUsd ?? 0), 0);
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
    // the free Gemini quota guard counts Gemini calls only (not cache hits, not paid Claude calls)
    callsSince: (since) => prisma.llmCall.count({ where: { createdAt: { gte: since }, model: { startsWith: "gemini" } } }),
    cacheGet: async (key) => (await prisma.llmCache.findUnique({ where: { key } }))?.text ?? null,
    cachePut: async (key, purpose, text) => { await prisma.llmCache.upsert({ where: { key }, create: { key, purpose, text }, update: {} }); },
  };
}
