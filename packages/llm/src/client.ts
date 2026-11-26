import { createHash } from "node:crypto";
import { z } from "zod";
import { LlmOutputError, type LlmRequest, type LlmTransport } from "./types";

export const MAX_REPAIRS = 2;

/** What gets recorded per model call (-> LlmCall table). */
export interface LlmCallRecord {
  projectId?: string;
  purpose: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
  ok: boolean;
}

export interface LlmHooks {
  /** Throw (e.g. BudgetExceededError) to stop a call before it is made. */
  beforeCall?(info: { projectId?: string; purpose: string }): Promise<void>;
  afterCall?(record: LlmCallRecord): Promise<void>;
  /** Response cache by content hash: a retry re-runs only the step that failed (story/script are reused). */
  cacheGet?(key: string): Promise<string | null>;
  cachePut?(key: string, purpose: string, text: string): Promise<void>;
  /** Every reply that failed validation, raw (2026-11-22: the A/B's failed replies were never stored). */
  onInvalid?(reply: { purpose: string; model: string; attempt: number; text: string; errors: string[]; projectId?: string }): void;
}

/** Steps whose answer depends only on their input: cached by content hash. The shot list is not
 * cached (a re-plan should be able to differ); its inputs (story, script) are. */
// "concepts" is never cached: Regenerate must give a new set
export const CACHED_PURPOSES = new Set(["concept_judge", "story", "script", "refvideo", "refselect", "continuity", "reference", "face_check"]);

export function requestKey(req: { purpose: string; system: string; prompt: string; images?: { data: Buffer | string }[]; model?: string }, schema: unknown): string {
  const h = createHash("sha256");
  h.update(JSON.stringify({ p: req.purpose, s: req.system, q: req.prompt, m: req.model ?? "", sc: schema }));
  for (const img of req.images ?? []) h.update(createHash("sha256").update(typeof img.data === "string" ? img.data : img.data).digest());
  return h.digest("hex");
}

export interface StructuredRequest<T> {
  purpose: string;
  planMode?: LlmRequest["planMode"];
  system: string;
  prompt: string;
  images?: LlmRequest["images"];
  projectId?: string;
  model?: string; // pin the model (no fallback)
  /** Extra checks after Zod (e.g. references). Errors go into the repair prompt. */
  check?: (value: T) => string[];
  /** Repairs before giving up (default MAX_REPAIRS); the planner's story rules need a few more. */
  maxRepairs?: number;
  /** Map free-form values onto the schema before validation (e.g. "eye-level" -> eye_level). */
  normalize?: (json: unknown) => unknown;
  /**
   * Round 2c: when the last reply is valid JSON in the schema and only the extra checks still fail after the repairs,
   * return it with `unresolved` (the checks' errors) instead of throwing, so the caller can show the problem and ask.
   * A reply that never matched the schema still throws.
   */
  lenient?: boolean;
}

/** USD per million tokens. The Gemini free tier is $0, so the defaults are 0. */
export interface Pricing {
  inputPerMTok: number;
  outputPerMTok: number;
}

/**
 * LLM wrapper (SPEC §6.1): ask for JSON only, parse, validate with Zod,
 * run extra checks; on failure re-prompt WITH the errors, up to 2 repairs.
 */
export class LlmClient {
  constructor(
    private readonly transport: LlmTransport,
    private readonly hooks: LlmHooks = {},
    private readonly pricing: Pricing = { inputPerMTok: 0, outputPerMTok: 0 },
  ) {}

  get provider(): string {
    return this.transport.name;
  }

  async structured<S extends z.ZodType>(schema: S, req: StructuredRequest<z.infer<S>>): Promise<{ value: z.infer<S>; repairs: number; model: string; unresolved?: string[] }> {
    const jsonSchema = toGeminiSchema(schema);
    let prompt = req.prompt;
    let errors: string[] = [];

    const max = req.maxRepairs ?? MAX_REPAIRS;
    const key = CACHED_PURPOSES.has(req.purpose) && this.hooks.cacheGet ? requestKey(req, jsonSchema) : null;
    if (key) {
      const hit = await this.hooks.cacheGet!(key).catch(() => null);
      if (hit) {
        const cached = validate(schema as z.ZodType<z.infer<S>>, hit, req.check, req.normalize);
        if (cached.errors.length === 0) return { value: cached.value as z.infer<S>, repairs: 0, model: "cache" };
      }
    }
    let resends = 0;
    let lastValid: { value: z.infer<S>; model: string } | null = null;
    for (let attempt = 0; attempt <= max; attempt++) {
      await this.hooks.beforeCall?.({ projectId: req.projectId, purpose: req.purpose });
      const res = await this.transport.complete({ purpose: req.purpose, system: req.system, prompt, images: req.images, jsonSchema, attempt, ...(req.model ? { model: req.model } : {}), ...(req.planMode ? { planMode: req.planMode } : {}) });

      const result = validate(schema as z.ZodType<z.infer<S>>, res.text, req.check, req.normalize);
      errors = result.errors;
      if (errors.length) try { this.hooks.onInvalid?.({ purpose: req.purpose, model: res.model, attempt, text: res.text, errors, projectId: req.projectId }); } catch { /* recording never breaks a call */ }
      await this.hooks.afterCall?.({
        projectId: req.projectId,
        purpose: req.purpose,
        model: res.model,
        inputTokens: res.inputTokens,
        outputTokens: res.outputTokens,
        costUsd: res.costUsd ?? (res.inputTokens * this.pricing.inputPerMTok + res.outputTokens * this.pricing.outputPerMTok) / 1e6,
        ok: errors.length === 0,
      });
      if (result.value !== undefined) lastValid = { value: result.value as z.infer<S>, model: res.model };
      if (errors.length === 0) {
        if (key && attempt === 0) await this.hooks.cachePut?.(key, req.purpose, res.text).catch(() => undefined);
        return { value: result.value as z.infer<S>, repairs: attempt, model: res.model };
      }

      // not JSON at all (an empty or cut-off reply, even in JSON-schema mode): ask the same thing again,
      // up to JSON_RESENDS times, before it counts as a repair (ice-cream-kidnapper-structure, 2026-11-21)
      if (errors[0] === NOT_JSON && resends < JSON_RESENDS) {
        resends++;
        attempt--;
        continue;
      }
      prompt = repairPrompt(req.prompt, res.text, errors);
    }
    if (req.lenient && lastValid) return { value: lastValid.value, repairs: max, model: lastValid.model, unresolved: errors };
    throw new LlmOutputError(`model output still invalid after ${max} repairs: ${errors.slice(0, 3).join("; ")}`, errors);
  }
}

const NOT_JSON = "the reply was not valid JSON; return a single JSON object and nothing else";
/** Unparseable replies resent with the same prompt before the repair loop starts counting. */
export const JSON_RESENDS = 2;

/** Parse + Zod + extra checks. Returns readable errors instead of throwing. */
export function validate<T>(schema: z.ZodType<T>, text: string, check?: (v: T) => string[], normalize?: (json: unknown) => unknown): { value?: T; errors: string[] } {
  let json: unknown;
  try {
    json = JSON.parse(stripFences(text));
  } catch {
    return { errors: [NOT_JSON] };
  }
  const parsed = schema.safeParse(normalize ? normalize(json) : json);
  if (!parsed.success) {
    return { errors: parsed.error.issues.map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`) };
  }
  return { value: parsed.data, errors: check?.(parsed.data) ?? [] };
}

/** Same task again, plus what was wrong and the previous reply (SPEC §6.1). */
function repairPrompt(original: string, previous: string, errors: string[]): string {
  return [
    original,
    "",
    "Your previous reply was rejected. Problems:",
    ...errors.slice(0, 20).map((e) => `- ${e}`),
    "",
    "Previous reply:",
    previous.slice(0, 4000),
    "",
    "Return the corrected JSON only.",
  ].join("\n");
}

function stripFences(text: string): string {
  return text.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
}

/** Zod -> JSON Schema for Gemini's responseJsonSchema (drop the $schema meta key). */
function toGeminiSchema(schema: z.ZodType): unknown {
  const { $schema: _ignored, ...rest } = z.toJSONSchema(schema, { unrepresentable: "any" }) as Record<string, unknown>;
  return stripBounds(rest);
}

/**
 * Gemini rejects response schemas with "too many states" (HTTP 400) once lengths, item counts and
 * number bounds pile up on a nested schema (the v7 shot list hit it, 2026-11-21). Those bounds are
 * enforced by Zod after the reply anyway (and fed back into the repair loop), so the schema sent
 * to the model keeps only the shape, types, enums and required fields.
 */
const BOUND_KEYS = new Set(["minItems", "maxItems", "minLength", "maxLength", "minimum", "maximum", "exclusiveMinimum", "exclusiveMaximum", "pattern", "format", "default", "additionalProperties"]);
export function stripBounds(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(stripBounds);
  if (!node || typeof node !== "object") return node;
  return Object.fromEntries(Object.entries(node as Record<string, unknown>).filter(([k]) => !BOUND_KEYS.has(k)).map(([k, v]) => [k, stripBounds(v)]));
}
