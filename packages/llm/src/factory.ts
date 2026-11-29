import { QuotaExceededError } from "./types";
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { CLAUDE_PLANNING_PURPOSES, ClaudeTransport, FallbackTransport, isGeminiUnavailable, RoutedTransport, type ClaudeSpend } from "./claude";
import { ChainTransport, MemoryExhaustionStore, type ChainLink, type ExhaustionStore } from "./quota";
import { dirname, join } from "node:path";
import { FixtureTransport } from "./fixture";
import { GeminiTransport, vertexFromEnv } from "./gemini";
import { appendVertexSpend, vertexSpentUsd } from "./vertexSpend";
import { BudgetExceededError, type LlmErrorEvent, type LlmRequest, type LlmResponse, type LlmTransport } from "./types";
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
  /** the Gemini model plans are made on (default GEMINI_VISION_MODEL = flash; never flash-lite for Idea mode) */
  GEMINI_PLANNER_MODEL?: string;
  CLAUDE_PLANNER_MODEL?: string;
  /** hard cap on Claude spend per UTC day, from the ledger ($) */
  CLAUDE_MAX_USD?: number;
  /** the paid last link of the judge chain (Shayan, 2026-11-22: claude-sonnet-5-5, 91.2% agreement) */
  CLAUDE_JUDGE_MODEL?: string;
  /** daily cap on Claude JUDGE spend ($), from the ledger (env JUDGE_CLAUDE_DAILY_CAP_USD, default 3) */
  JUDGE_CLAUDE_DAILY_CAP_USD?: number;
  /** "flash" = judges on Gemini Flash only (+ Claude as the outage fallback); unset = flash -> flash-lite -> Claude */
  JUDGE_CHAIN?: string;
}

/** Same choice in the API and the worker: Gemini, or saved fixtures (zero calls). */
export function createTransport(cfg: LlmConfig, opts: { onError?: (e: LlmErrorEvent) => void; store?: ExhaustionStore } = {}): LlmTransport {
  if (cfg.LLM_PROVIDER === "gemini") {
    // one shared "model X is out until T" registry (Redis in the apps; memory otherwise)
    const vertex = vertexFromEnv();
    // quota marks are per backend: an AI Studio daily-quota mark must never block flash on Vertex (2026-11-23:
    // a stale "flash out until 13:30 IST" mark sent a Vertex Script-mode plan to flash-lite)
    const store = scopeStore(opts.store ?? new MemoryExhaustionStore(), vertex ? "vertex:" : "");
    // Vertex is paid: every call in the ledger, VERTEX_MAX_USD (default $30) pauses jobs (Shayan 2026-11-22)
    const vertexBudget = vertex ? { capUsd: vertexCap(), spentUsd: () => vertexSpentUsd(ledgerPath()), onSpend: (s: Parameters<typeof appendVertexSpend>[1]) => appendVertexSpend(ledgerPath(), s) } : undefined;
    const gemini = new GeminiTransport({ apiKey: cfg.GEMINI_API_KEY, ...(vertex ? { vertex, vertexBudget } : {}), textModel: cfg.GEMINI_TEXT_MODEL, visionModel: cfg.GEMINI_VISION_MODEL, onError: opts.onError, store });
    // Claude needs a key (read by the SDK from the environment, never logged)
    const hasClaude = !!process.env.ANTHROPIC_API_KEY;
    const claudeFor = (model: string) => new ClaudeTransport({ model, onSpend: appendClaudeSpend, capUsd: claudeCaps(cfg).total, spentUsd: () => claudeSpentUsd(), store,
      onSchemaRejected: (message) => appendInvalidReply({ purpose: "schema", model, attempt: 0, text: "", errors: [`structured outputs rejected our schema: ${message}`] }) });
    const note = (from: string, to: string | null, why: string) => opts.onError?.({ purpose: "continuity", model: from, attempt: 0, message: `${from} unavailable (${why}); ${to ? `switching to ${to}` : "no model left: waiting for the quota reset"}`, final: false });
    // judging: flash -> flash-lite -> Claude Sonnet (Claude only when both Gemini models are out; $3/day cap)
    const links = judgeChainLinks(cfg, gemini, hasClaude ? claudeFor : undefined);
    const judging = new ChainTransport(links, store, { onSwitch: note });
    // planning: Gemini first (skipped at once when the registry says it is out), Claude after; LLM_PLANNER=claude: Claude only
    const planNote = (purpose: string, reason: string) => opts.onError?.({ purpose, model: "claude", attempt: 0, message: `Gemini unavailable, planning on Claude: ${reason}`, final: false });
    const planner = hasClaude ? claudeFor(cfg.CLAUDE_PLANNER_MODEL || "claude-sonnet-5-5") : null;
    // Part E (Shayan 2026-11-22): plans are made on flash; flash-lite only for a Script-mode plan when flash is out
    // (Script mode parses, it doesn't write); an Idea-mode plan waits (or goes to Claude) instead
    const gemPlan = new PlanModelTransport(gemini, cfg.GEMINI_PLANNER_MODEL || cfg.GEMINI_VISION_MODEL, cfg.GEMINI_JUDGE_FALLBACK_MODEL || cfg.GEMINI_TEXT_MODEL);
    const planning = !planner ? gemPlan : cfg.LLM_PLANNER === "claude" ? planner : new FallbackTransport(gemPlan, planner, planNote);
    return new RoutedTransport(gemini, { ...judgeRoutes(judging), ...Object.fromEntries(CLAUDE_PLANNING_PURPOSES.map((p) => [p, planning])) });
  }
  return new FixtureTransport(findFixtures());
}

/**
 * JUDGE_CHAIN (Shayan 2026-11-29, docs/CHEAP_SETUP_1129.md): unset / "default" = today's chain (flash -> flash-lite ->
 * Claude). "flash" = every check on Gemini Flash (paid tier allowed): no flash-lite link, a 429 retried in place (up to 2
 * times, <= 20 s each) and then marked out for 60 s only, an old free-tier "out until midnight" mark ignored; Claude stays
 * the outage fallback under its daily judge cap. Read from the config, else the process env (.env). Unknown = default.
 */
export type JudgeChainMode = "default" | "flash";
export function judgeChainMode(cfg: { JUDGE_CHAIN?: string } = {}, env: Record<string, string | undefined> = process.env): JudgeChainMode {
  return ((cfg.JUDGE_CHAIN ?? env.JUDGE_CHAIN ?? "").trim().toLowerCase() === "flash") ? "flash" : "default";
}
export const FLASH_ONLY_RETRY = { tries: 2, maxWaitMs: 20_000, markMs: 60_000 } as const;

/** The judge chain's links for this config (pure apart from the transports it is handed). */
export function judgeChainLinks(cfg: LlmConfig, gemini: LlmTransport, claudeFor?: (model: string) => LlmTransport, env: Record<string, string | undefined> = process.env): ChainLink[] {
  const flashOnly = judgeChainMode(cfg, env) === "flash";
  const lite = cfg.GEMINI_JUDGE_FALLBACK_MODEL || cfg.GEMINI_TEXT_MODEL;
  const links: ChainLink[] = [{ model: cfg.GEMINI_VISION_MODEL, transport: gemini, ...(flashOnly ? { shortRetry: { ...FLASH_ONLY_RETRY } } : {}) }];
  if (!flashOnly && cfg.JUDGE_ON_QUOTA !== "wait" && lite !== cfg.GEMINI_VISION_MODEL) links.push({ model: lite, transport: gemini });
  if (claudeFor) {
    const cap = claudeCaps(cfg, env).judge;
    const model = cfg.CLAUDE_JUDGE_MODEL || "claude-sonnet-5-5";
    links.push({ model, transport: claudeFor(model), capUsd: cap, spentUsd: () => claudeSpentUsd(undefined, undefined, CHAIN_JUDGE_PURPOSES) });
  }
  return links;
}

/**
 * The judge purposes that run on the judge chain (flash -> flash-lite -> Claude, quota marks shared, all out = the job
 * waits): the keyframe / clip judge and, gap #4 (2026-11-26), the in-picture text read-back (textread, purpose
 * "text_read"). Leftovers L1 (2026-11-26): the other keyframe-gate judges too: the product read (product_check), the
 * realism reads (crowd_check, traffic_check, signage_check; worker realismGate REALISM_PURPOSE) and the face-match judge
 * (face_match, FACE_MODEL=1). Before, those went to plain Gemini (no fallback model, no shared quota marks).
 * The Claude link's daily judge cap counts all of them.
 */
export const CHAIN_JUDGE_PURPOSES = ["continuity", "text_read", "product_check", "crowd_check", "traffic_check", "signage_check", "face_match"] as const;
export const judgeRoutes = (judging: LlmTransport): Record<string, LlmTransport> => Object.fromEntries(CHAIN_JUDGE_PURPOSES.map((p) => [p, judging]));

/** Plans on the planner model (flash); a Script-mode plan may fall back to lite when flash is out, an Idea-mode plan never. */
export class PlanModelTransport implements LlmTransport {
  readonly name = "gemini-plan";
  constructor(private readonly gemini: LlmTransport, readonly planModel: string, readonly liteModel: string) {}
  async complete(req: LlmRequest): Promise<LlmResponse> {
    try {
      return await this.gemini.complete({ ...req, model: req.model ?? this.planModel });
    } catch (err) {
      const out = isGeminiUnavailable(err) && (err as Error)?.name !== "VertexPausedError";
      if (!out || req.planMode !== "script" || req.model || this.liteModel === this.planModel) throw err;
      return this.gemini.complete({ ...req, model: this.liteModel });
    }
  }
}

/** The same registry under a key prefix (one namespace per Gemini backend). */
export function scopeStore(store: ExhaustionStore, prefix: string): ExhaustionStore {
  if (!prefix) return store;
  return { until: (m) => store.until(prefix + m), mark: (m, u, r) => store.mark(prefix + m, u, r) };
}

/** Vertex hard cap in $ (env VERTEX_MAX_USD, default 30). */
export function vertexCap(env: Record<string, string | undefined> = process.env): number {
  const v = env.VERTEX_MAX_USD;
  return v === undefined || v === "" || Number.isNaN(Number(v)) ? 30 : Number(v);
}

/**
 * Claude caps ($ per UTC day): the config object first, then the process environment (.env), then the
 * defaults. The apps pass their parsed env, which does not carry these keys, so .env must be read here.
 */
export function claudeCaps(cfg: Pick<LlmConfig, "CLAUDE_MAX_USD" | "JUDGE_CLAUDE_DAILY_CAP_USD"> = {}, env: Record<string, string | undefined> = process.env): { total: number; judge: number } {
  const num = (v: unknown, d: number) => (v === undefined || v === "" || Number.isNaN(Number(v)) ? d : Number(v));
  return { total: num(cfg.CLAUDE_MAX_USD ?? env.CLAUDE_MAX_USD, 8), judge: num(cfg.JUDGE_CLAUDE_DAILY_CAP_USD ?? env.JUDGE_CLAUDE_DAILY_CAP_USD, 3) };
}

/** The repo's spend ledger (out/spend/ledger.jsonl at the repo root, next to pnpm-workspace.yaml). */
export function ledgerPath(dir = process.cwd()): string {
  // tests point this at a temp file so they never write to (or count against) the real ledger
  if (process.env.SPEND_LEDGER_FILE) return process.env.SPEND_LEDGER_FILE;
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

/**
 * Every invalid LLM reply, raw, one JSON line per reply in out/llm/replies/<UTC date>.jsonl (git-ignored):
 * failures become replayable fixtures (2026-11-22: the Claude A/B's failed replies were never stored).
 */
export function appendInvalidReply(r: { purpose: string; model: string; attempt: number; text: string; errors: string[]; projectId?: string }, dir = join(dirname(ledgerPath()), "..", "llm", "replies")): void {
  try {
    mkdirSync(dir, { recursive: true });
    appendFileSync(join(dir, `${new Date().toISOString().slice(0, 10)}.jsonl`), JSON.stringify({ time: new Date().toISOString(), ...r, text: r.text.slice(0, 60_000), errors: r.errors.slice(0, 40) }) + "\n");
  } catch { /* recording never breaks a call */ }
}

/** Today's (UTC) Claude $, from the ledger: the daily cap is checked against this before every call. */
export function claudeSpentUsd(file = ledgerPath(), day = new Date().toISOString().slice(0, 10), purpose?: string | readonly string[]): number {
  const purposes = purpose === undefined ? undefined : typeof purpose === "string" ? [purpose] : purpose;
  if (!existsSync(file)) return 0;
  return readFileSync(file, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as { app?: string; jobUsd?: number | null; time?: string; item?: string })
    .filter((r) => r.app === "anthropic" && (!day || r.time?.startsWith(day)) && (!purposes || purposes.some((p) => r.item?.startsWith(`${p} `))))
    .reduce((sum, r) => sum + (r.jobUsd ?? 0), 0);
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
    onInvalid: (reply) => appendInvalidReply(reply),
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
