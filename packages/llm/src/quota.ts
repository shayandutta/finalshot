import { BudgetExceededError, QuotaExceededError, UnsupportedInputError, type LlmRequest, type LlmResponse, type LlmTransport } from "./types";

/**
 * Quota-aware model switching (the owner's decision, 2026-11-22): judging runs flash -> flash-lite -> Claude
 * Sonnet, Claude only when BOTH Gemini models are out; planning runs Gemini -> Claude. A model known to be
 * out is never called again until its quota resets.
 *
 * Error shapes (redacted). Honest provenance:
 *   503, VERBATIM from our 2026-11-21 storyboard run (golden output):
 *     {"error":{"code":503,"message":"This model is currently experiencing high demand. Spikes in demand are
 *     usually temporary. Please try again later.","status":"UNAVAILABLE"}}
 *   429: the bodies were never stored (only the worker log has them, and it was not kept), so the split below
 *   follows Google's documented RESOURCE_EXHAUSTED format: a QuotaFailure with a quotaId that names the window
 *   (GenerateRequestsPerDayPerProjectPerModel-FreeTier vs ...PerMinute...) and a RetryInfo "retryDelay":"37s";
 *   "limit: 0" = a model with no free quota at all. The first real 429 the new code sees is logged in full
 *   (key redacted) through onError: check it against this note.
 */

/** Where "model X is out until T" lives: Redis in the worker and the API (shared, survives restarts), memory in tests. */
export interface ExhaustionStore {
  /** epoch ms until which the model is out, or null */
  until(model: string): Promise<number | null>;
  mark(model: string, untilMs: number, reason: string): Promise<void>;
}

export class MemoryExhaustionStore implements ExhaustionStore {
  private readonly map = new Map<string, number>();
  constructor(private readonly now: () => number = Date.now) {}
  async until(model: string) { const u = this.map.get(model); return u && u > this.now() ? u : null; }
  async mark(model: string, untilMs: number) { this.map.set(model, untilMs); }
}

/** A minimal Redis client shape (ioredis): no new dependency here, the app passes its own client. */
export interface RedisLike {
  get(key: string): Promise<string | null>;
  set(key: string, value: string, mode: "PX", ms: number): Promise<unknown>;
}
export class RedisExhaustionStore implements ExhaustionStore {
  constructor(private readonly redis: RedisLike, private readonly now: () => number = Date.now) {}
  private key(model: string) { return `llm:exhausted:${model}`; }
  async until(model: string) {
    const v = await this.redis.get(this.key(model)).catch(() => null);
    const u = v ? (JSON.parse(v) as { until: number }).until : null;
    return u && u > this.now() ? u : null;
  }
  async mark(model: string, untilMs: number, reason: string) {
    const ttl = Math.max(1000, untilMs - this.now()); // TTL = time until the reset: the key expires by itself
    await this.redis.set(this.key(model), JSON.stringify({ until: untilMs, reason: reason.slice(0, 300) }), "PX", ttl).catch(() => undefined);
  }
}

/** Gemini's free daily quotas reset at midnight Pacific time (computed with DST, never a fixed IST hour). */
export function nextPacificMidnight(now = Date.now()): number {
  const d = new Date(now);
  const pt = new Date(d.toLocaleString("en-US", { timeZone: "America/Los_Angeles" }));
  const offsetMs = d.getTime() - pt.getTime(); // UTC - Pacific
  const nextMidnightPt = new Date(pt.getFullYear(), pt.getMonth(), pt.getDate() + 1);
  return nextMidnightPt.getTime() + offsetMs;
}

/** A 429 that won't clear today (per-day quota, or a model with "limit: 0") vs a per-minute rate limit. */
export function is429Daily(message: string): boolean {
  return /PerDay|per[_ ]day|\blimit:\s*0\b|"limit"\s*:\s*0\b/i.test(message);
}

/** The model is out (Gemini daily quota, the Claude judge cap, two Claude errors): try the next one. */
export class ModelExhaustedError extends QuotaExceededError {
  constructor(readonly model: string, readonly untilMs: number, why: string) {
    super(`${model} is out until ${new Date(untilMs).toISOString().slice(0, 16)} UTC: ${why}`, Math.max(0, untilMs - Date.now()));
    this.name = "ModelExhaustedError";
  }
}

export interface ChainLink {
  model: string;
  transport: LlmTransport;
  /** paid links: a daily cap ($) and what was spent today; over it = out until the reset */
  capUsd?: number;
  spentUsd?: () => number;
  /**
   * JUDGE_CHAIN=flash (paid-tier Flash, 2026-11-29): a quota error on this link is a short rate limit, not a free-tier
   * daily cut: retry it in place `tries` times (waiting the error's retryAfter, at most maxWaitMs), then mark it out for
   * only markMs (never until the Pacific-midnight reset) and go on to the next link.
   */
  shortRetry?: { tries: number; maxWaitMs: number; markMs: number };
}

/**
 * The judge chain: each link in order, skipping models the registry says are out (zero calls to them).
 * A quota/budget error marks the link out and moves on; a paid link that errors twice in a row is marked
 * out too. When every link is out: QuotaExceededError("waiting for judge quota") with retryAfterMs = the
 * earliest reset, so the job pauses (never fails, never passes frames unjudged).
 */
export class ChainTransport implements LlmTransport {
  readonly name: string;
  private readonly errors = new Map<string, number>();
  constructor(private readonly links: ChainLink[], private readonly store: ExhaustionStore, private readonly opts: { now?: () => number; onSwitch?: (from: string, to: string | null, why: string) => void; label?: string; sleep?: (ms: number) => Promise<void> } = {}) {
    this.name = `chain(${links.map((l) => l.model).join(">")})`;
  }
  private now() { return this.opts.now?.() ?? Date.now(); }

  /** One link's call; a shortRetry link retries quota errors in place first (VertexPausedError never: it is the cap). */
  private async callLink(link: ChainLink, req: LlmRequest): Promise<LlmResponse> {
    for (let attempt = 0; ; attempt++) {
      try {
        return await link.transport.complete({ ...req, model: link.model, quickFail: true });
      } catch (err) {
        const quota = (err instanceof QuotaExceededError || err instanceof BudgetExceededError) && (err as Error)?.name !== "VertexPausedError";
        if (!link.shortRetry || !quota || attempt >= link.shortRetry.tries) throw err;
        const after = (err as QuotaExceededError).retryAfterMs;
        const wait = Math.min(link.shortRetry.maxWaitMs, after && after > 0 ? after : 2000 * (attempt + 1));
        await (this.opts.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms))))(wait);
      }
    }
  }

  async complete(req: LlmRequest): Promise<LlmResponse> {
    let earliest = Infinity;
    // a pinned model (golden runs pin their judge) is where the chain starts, not a reason to stop
    const start = Math.max(0, req.model ? this.links.findIndex((l) => l.model === req.model) : 0);
    for (const [i, link] of this.links.entries()) {
      if (i < start) continue;
      const next = this.links[i + 1]?.model ?? null;
      const out = await this.store.until(link.model);
      // a shortRetry link (paid-tier Flash) ignores a long free-tier mark ("out until Pacific midnight"): no cooldown wait
      const stale = !!out && !!link.shortRetry && out - this.now() > link.shortRetry.markMs;
      if (out && !stale) { earliest = Math.min(earliest, out); continue; }
      if (link.capUsd !== undefined && link.spentUsd && link.spentUsd() >= link.capUsd) {
        const until = nextPacificMidnight(this.now());
        await this.store.mark(link.model, until, `daily cap $${link.capUsd} reached`);
        earliest = Math.min(earliest, until);
        this.opts.onSwitch?.(link.model, next, `daily cap $${link.capUsd} reached`);
        continue;
      }
      try {
        const res = await this.callLink(link, req);
        this.errors.set(link.model, 0);
        return res;
      } catch (err) {
        if (link.shortRetry && (err instanceof QuotaExceededError || err instanceof BudgetExceededError) && (err as Error)?.name !== "VertexPausedError") {
          const until = this.now() + link.shortRetry.markMs;
          await this.store.mark(link.model, until, `rate limited after ${link.shortRetry.tries} retries: ${(err as Error).message}`);
          earliest = Math.min(earliest, until);
          this.opts.onSwitch?.(link.model, next, (err as Error).message.slice(0, 160));
          continue;
        }
        if ((err as Error)?.name === "VertexPausedError") throw err; // paused for the owner: no other model takes over
        if (err instanceof UnsupportedInputError) throw err; // VIDEO_JUDGE: not an error of the model (no mark, no count); the caller falls back to frames
        const quota = err instanceof QuotaExceededError || err instanceof BudgetExceededError;
        const paid = link.capUsd !== undefined;
        const n = (this.errors.get(link.model) ?? 0) + 1;
        this.errors.set(link.model, quota ? 0 : n);
        if (!quota && !(paid && n >= 2)) throw err; // a real error on a free model, or the first error on a paid one
        const until = err instanceof ModelExhaustedError ? err.untilMs : quota && (err as QuotaExceededError).retryAfterMs ? this.now() + (err as QuotaExceededError).retryAfterMs! : nextPacificMidnight(this.now());
        if (!(err instanceof ModelExhaustedError)) await this.store.mark(link.model, until, quota ? (err as Error).message : "2 errors in a row");
        earliest = Math.min(earliest, until);
        this.opts.onSwitch?.(link.model, next, (err as Error).message.slice(0, 160));
      }
    }
    const resume = Number.isFinite(earliest) ? earliest : nextPacificMidnight(this.now());
    throw new QuotaExceededError(`waiting for ${this.opts.label ?? "judge"} quota: ${this.links.map((l) => l.model).join(", ")} are all out; resumes ${new Date(resume).toISOString().slice(0, 16)} UTC`, Math.max(0, resume - this.now()));
  }
}
