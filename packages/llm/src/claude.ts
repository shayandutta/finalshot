import Anthropic from "@anthropic-ai/sdk";
import { ModelExhaustedError, nextPacificMidnight, type ExhaustionStore } from "./quota";
import { BudgetExceededError, QuotaExceededError, UnsupportedInputError, type LlmRequest, type LlmResponse, type LlmTransport } from "./types";
import { assertLiveCallAllowed } from "./gemini";

/**
 * Claude for the planning steps (Shayan approved a paid key for Claude only, 2026-11-22).
 * - structured outputs: the same JSON Schema the Gemini path sends (shape, types, enums, required), plus
 *   additionalProperties: false on every object; Zod still validates every reply. If the API rejects the
 *   schema as too complex, the call is repeated without it (plain JSON) and counted in `schemaFallbacks`.
 * - prompt caching: the long, stable system prompt is a cache breakpoint.
 * - refusals: server-side fallbacks ("default" routes by refusal category); a refusal of the whole chain
 *   is an error, never an empty plan.
 * - spend: every call reports tokens and $ (from the API's usage) through onSpend; a hard cap is checked
 *   before each call.
 */

/** $ per million tokens (Claude API, 2026-11). Cache writes (5 min) cost 1.25x input. */
export const CLAUDE_PRICES: Record<string, { input: number; output: number; cacheRead: number; cacheWrite: number }> = {
  "claude-sonnet-5-5": { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 },
  "claude-haiku-5-5": { input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite: 0.125 },
  "claude-opus-5-5": { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 },
};

export interface ClaudeSpend {
  purpose: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  costUsd: number;
  schemaFallback: boolean;
}

export interface ClaudeOptions {
  apiKey?: string;
  model: string;
  effort?: "low" | "medium" | "high";
  maxTokens?: number;
  /** every call's usage and $ (the caller appends it to the spend ledger) */
  onSpend?: (s: ClaudeSpend) => void;
  /** hard cap in $; `spentUsd` returns what was spent so far (from the ledger) */
  capUsd?: number;
  spentUsd?: () => number;
  /** tests: a fake client */
  client?: Pick<Anthropic, "beta">;
  /** the API rejected our JSON Schema for structured outputs: its message (recorded for diagnosis) */
  onSchemaRejected?: (message: string) => void;
  /** the shared quota registry: a billing / credit error marks this model out (no retries) */
  store?: ExhaustionStore;
}

/** Usage -> $ (uncached input, cache reads and writes, output). */
export function claudeCostUsd(model: string, u: { input_tokens: number; output_tokens: number; cache_read_input_tokens?: number | null; cache_creation_input_tokens?: number | null }): number {
  const p = CLAUDE_PRICES[model] ?? CLAUDE_PRICES["claude-sonnet-5-5"]!;
  return (u.input_tokens * p.input + (u.cache_read_input_tokens ?? 0) * p.cacheRead + (u.cache_creation_input_tokens ?? 0) * p.cacheWrite + u.output_tokens * p.output) / 1e6;
}

/** The JSON Schema for Claude's structured outputs: every object closed (additionalProperties: false). */
export function strictSchema(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(strictSchema);
  if (!node || typeof node !== "object") return node;
  const out = Object.fromEntries(Object.entries(node as Record<string, unknown>).map(([k, v]) => [k, strictSchema(v)]));
  if (out.type === "object" || out.properties) out.additionalProperties = false;
  return out;
}

/** "Your credit balance is too low", 402, billing / plan limits: Claude is out until someone tops it up. */
export function isAnthropicBillingError(err: unknown): boolean {
  const e = err as { status?: number; message?: string };
  return e?.status === 402 || /credit balance|billing|purchase credits|plans? (&|and) billing|spend limit|usage limit/i.test(String(e?.message ?? ""));
}

export class ClaudeTransport implements LlmTransport {
  readonly name = "claude";
  private readonly client: Pick<Anthropic, "beta">;
  schemaFallbacks = 0;

  constructor(private readonly opts: ClaudeOptions) {
    // the key comes from the environment (ANTHROPIC_API_KEY); it is never logged
    this.client = opts.client ?? new Anthropic(opts.apiKey ? { apiKey: opts.apiKey } : {});
  }

  /** A billing/credit error: mark this model out in the registry (until the next quota reset) and stop. */
  private async quotaOut(err: unknown, model: string): Promise<void> {
    if (!isAnthropicBillingError(err)) return;
    const until = nextPacificMidnight();
    await this.opts.store?.mark(model, until, `Anthropic billing: ${String((err as Error).message).slice(0, 200)}`);
    throw new ModelExhaustedError(model, until, "Anthropic credit/billing limit (top up to continue)");
  }

  async complete(req: LlmRequest): Promise<LlmResponse> {
    if (!this.opts.client) assertLiveCallAllowed("claude");
    const out = await this.opts.store?.until(this.opts.model);
    if (out) throw new ModelExhaustedError(this.opts.model, out, "marked out in the quota registry");
    if (this.opts.capUsd !== undefined && this.opts.spentUsd) {
      const spent = this.opts.spentUsd();
      if (spent >= this.opts.capUsd) throw new BudgetExceededError(spent, this.opts.capUsd, "Claude daily cap reached (all projects, today, CLAUDE_MAX_USD)");
    }
    const model = this.opts.model;
    // VIDEO_JUDGE: Claude takes images only; a video is refused before any call (no spend), the caller uses frames
    const notImage = (req.images ?? []).find((img) => !img.mimeType.startsWith("image/"));
    if (notImage) throw new UnsupportedInputError(model, notImage.mimeType);
    const content: Anthropic.Beta.BetaContentBlockParam[] = [
      ...(req.images ?? []).map((img) => ({ type: "image" as const, source: { type: "base64" as const, media_type: img.mimeType as "image/png", data: img.data.toString("base64") } })),
      { type: "text" as const, text: req.prompt },
    ];
    // without structured outputs the model must still see the schema: as text in the prompt
    const schemaText = req.jsonSchema ? `\n\nReply with ONE JSON object that matches this JSON Schema exactly (field names and enum values as written):\n${JSON.stringify(req.jsonSchema)}` : "";
    const withText: Anthropic.Beta.BetaContentBlockParam[] = [...content.slice(0, -1), { type: "text" as const, text: `${req.prompt}${schemaText}` }];
    const send = (withSchema: boolean) =>
      this.client.beta.messages.create({
        model,
        max_tokens: this.opts.maxTokens ?? 16000,
        betas: ["server-side-fallback-2026-07-01"],
        fallbacks: "default",
        system: [{ type: "text", text: req.system, cache_control: { type: "ephemeral" } }],
        output_config: {
          effort: this.opts.effort ?? "medium",
          ...(withSchema && req.jsonSchema ? { format: { type: "json_schema", schema: strictSchema(req.jsonSchema) } } : {}),
        },
        messages: [{ role: "user", content: withSchema ? content : withText }],
      } as never) as Promise<Anthropic.Beta.BetaMessage>;

    let schemaFallback = false;
    let res: Anthropic.Beta.BetaMessage;
    try {
      res = await send(true);
    } catch (err) {
      await this.quotaOut(err, model);
      // the schema itself was rejected (too complex for structured outputs): plain JSON with the schema as text
      if (req.jsonSchema && err instanceof Anthropic.BadRequestError && /schema|output_config|format/i.test(err.message)) {
        schemaFallback = true;
        this.schemaFallbacks++;
        this.opts.onSchemaRejected?.(err.message.slice(0, 1000));
        try {
          res = await send(false);
        } catch (err2) {
          await this.quotaOut(err2, model);
          throw err2;
        }
      } else throw err;
    }

    const usage = res.usage as Anthropic.Beta.BetaUsage;
    const costUsd = claudeCostUsd(model, usage);
    this.opts.onSpend?.({
      purpose: req.purpose, model: res.model ?? model,
      inputTokens: usage.input_tokens, outputTokens: usage.output_tokens,
      cacheReadTokens: usage.cache_read_input_tokens ?? 0, cacheWriteTokens: usage.cache_creation_input_tokens ?? 0,
      costUsd, schemaFallback,
    });
    if (res.stop_reason === "refusal") {
      const d = res.stop_details as { category?: string | null } | null | undefined;
      throw new Error(`Claude declined the request (${d?.category ?? "no category"})`);
    }
    const text = res.content.filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === "text").map((b) => b.text).join("");
    return { text, inputTokens: usage.input_tokens + (usage.cache_read_input_tokens ?? 0) + (usage.cache_creation_input_tokens ?? 0), outputTokens: usage.output_tokens, model: res.model ?? model, costUsd };
  }
}

/** Per-purpose routing: the planning steps go to Claude, everything else (judging) stays on the default. */
export class RoutedTransport implements LlmTransport {
  readonly name: string;
  constructor(private readonly fallback: LlmTransport, private readonly routes: Record<string, LlmTransport>) {
    this.name = `${fallback.name}+routes`;
  }
  complete(req: LlmRequest): Promise<LlmResponse> {
    const t = this.routes[req.purpose];
    // a pinned Gemini model (golden judges) is the default transport's business
    return (t ?? this.fallback).complete(t ? { ...req, model: undefined } : req);
  }
}

/** The planning steps (flash first, Claude as the fallback): concepts + their judge (Part 1), story, script, shot list, reference selector. */
export const CLAUDE_PLANNING_PURPOSES = ["concepts", "concept_judge", "story", "script", "shotlist", "refselect"] as const;

/** Gemini's free tier is out (quota) or overloaded (503): the error a fallback model takes over from. */
export function isGeminiUnavailable(err: unknown): boolean {
  const e = err as { name?: string; status?: number; message?: string };
  // QuotaExceededError covers ModelExhaustedError (the registry says the model is out: zero calls were made)
  return err instanceof QuotaExceededError || e?.name === "QuotaExceededError" || e?.status === 503 || /RESOURCE_EXHAUSTED|"status"\s*:\s*"UNAVAILABLE"|high demand|overloaded/i.test(String(e?.message ?? ""));
}

/**
 * Quota fallback (Shayan, 2026-11-22): try the primary (Gemini) with quickFail; when it is out of quota or
 * overloaded, the same request goes to the fallback (Claude). The answering model is in the response (and
 * so in LlmCall.model): which model planned or judged each film stays visible.
 */
export class FallbackTransport implements LlmTransport {
  readonly name: string;
  fallbacks = 0;
  constructor(private readonly primary: LlmTransport, private readonly fallback: LlmTransport, private readonly onFallback?: (purpose: string, reason: string) => void) {
    this.name = `${primary.name}>${fallback.name}`;
  }
  async complete(req: LlmRequest): Promise<LlmResponse> {
    try {
      return await this.primary.complete({ ...req, quickFail: true });
    } catch (err) {
      if (!isGeminiUnavailable(err) || (err as Error)?.name === "VertexPausedError") throw err; // Vertex paused: wait, no Claude
      this.fallbacks++;
      const why = String((err as Error).message ?? err).slice(0, 200);
      this.onFallback?.(req.purpose, why);
      try {
        return await this.fallback.complete({ ...req, model: undefined, quickFail: undefined });
      } catch (fallbackErr) {
        // Gemini was only overloaded (503, not quota) and the fallback can't run (capped / out / no credit):
        // wait the overload out on Gemini's own backoff (30 s, 2 min, 5 min) instead of failing the plan
        const overloadOnly = !(err instanceof QuotaExceededError) && ((err as { status?: number })?.status === 503 || /"status"\s*:\s*"UNAVAILABLE"|high demand|overloaded/i.test(why));
        const fallbackOut = fallbackErr instanceof BudgetExceededError || fallbackErr instanceof QuotaExceededError;
        if (overloadOnly && fallbackOut) {
          this.onFallback?.(req.purpose, `fallback unavailable (${String((fallbackErr as Error).message).slice(0, 120)}); retrying Gemini with backoff`);
          try {
            return await this.primary.complete({ ...req, quickFail: undefined });
          } catch (retryErr) {
            if (retryErr instanceof Error) retryErr.message = `Gemini stayed unavailable after backoff (${retryErr.message.slice(0, 200)}); fallback: ${(fallbackErr as Error).message}`;
            throw retryErr;
          }
        }
        // say BOTH reasons: "Claude capped" alone hides that Gemini is the one that is out (same error class kept)
        if (fallbackErr instanceof Error) fallbackErr.message = `Gemini is unavailable (${why}) and the fallback failed: ${fallbackErr.message}`;
        throw fallbackErr;
      }
    }
  }
}
