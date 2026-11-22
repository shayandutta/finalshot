import Anthropic from "@anthropic-ai/sdk";
import { BudgetExceededError, QuotaExceededError, type LlmRequest, type LlmResponse, type LlmTransport } from "./types";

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

export class ClaudeTransport implements LlmTransport {
  readonly name = "claude";
  private readonly client: Pick<Anthropic, "beta">;
  schemaFallbacks = 0;

  constructor(private readonly opts: ClaudeOptions) {
    // the key comes from the environment (ANTHROPIC_API_KEY); it is never logged
    this.client = opts.client ?? new Anthropic(opts.apiKey ? { apiKey: opts.apiKey } : {});
  }

  async complete(req: LlmRequest): Promise<LlmResponse> {
    if (this.opts.capUsd !== undefined && this.opts.spentUsd) {
      const spent = this.opts.spentUsd();
      if (spent >= this.opts.capUsd) throw new BudgetExceededError(spent, this.opts.capUsd);
    }
    const model = this.opts.model;
    const content: Anthropic.Beta.BetaContentBlockParam[] = [
      ...(req.images ?? []).map((img) => ({ type: "image" as const, source: { type: "base64" as const, media_type: img.mimeType as "image/png", data: img.data.toString("base64") } })),
      { type: "text" as const, text: req.prompt },
    ];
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
        messages: [{ role: "user", content }],
      } as never) as Promise<Anthropic.Beta.BetaMessage>;

    let schemaFallback = false;
    let res: Anthropic.Beta.BetaMessage;
    try {
      res = await send(true);
    } catch (err) {
      // the schema itself was rejected (too complex for structured outputs): plain JSON, Zod validates
      if (req.jsonSchema && err instanceof Anthropic.BadRequestError && /schema|output_config|format/i.test(err.message)) {
        schemaFallback = true;
        this.schemaFallbacks++;
        res = await send(false);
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

/** The planning steps Claude takes over (story, script, shot list, reference selector). */
export const CLAUDE_PLANNING_PURPOSES = ["story", "script", "shotlist", "refselect"] as const;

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
      if (!isGeminiUnavailable(err)) throw err;
      this.fallbacks++;
      this.onFallback?.(req.purpose, String((err as Error).message ?? err).slice(0, 200));
      return this.fallback.complete({ ...req, model: undefined, quickFail: undefined });
    }
  }
}
