// @google/genai ships as an ES module; our packages compile to CommonJS, so it is
// loaded with a dynamic import() (allowed from CommonJS) the first time it is needed.
type GenAIModule = typeof import("@google/genai", { with: { "resolution-mode": "import" } });
let genai: Promise<GenAIModule> | undefined;
const loadGenAI = () => (genai ??= import("@google/genai"));
import { QuotaExceededError, type LlmErrorEvent, type LlmRequest, type LlmResponse, type LlmTransport } from "./types";
import { is429Daily, ModelExhaustedError, nextPacificMidnight, type ExhaustionStore } from "./quota";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { isVertexBillingError, VertexPausedError, vertexCostUsd } from "./vertexSpend";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Gemini API free tier via the official @google/genai SDK (SPEC_ADDENDUM A3).
 * Model ids come from env; we never hard-code them. JSON output is requested
 * with responseMimeType + responseJsonSchema.
 *
 * Models: the continuity judge uses GEMINI_VISION_MODEL; everything else (planner, reference
 * descriptions) uses GEMINI_TEXT_MODEL, so a stronger judge never changes the planner.
 *
 * 429 / RESOURCE_EXHAUSTED: wait what Google asks for ("retry in 37s" / retryDelay) or back off
 * exponentially with jitter (2s, 4s, 8s ...). If the wait is longer than MAX_WAIT_MS (a daily
 * limit) or retries run out: QuotaExceededError(retryAfterMs), so the caller parks the work in
 * waiting_quota instead of failing it. 5xx: same backoff, then the original error.
 * Every failure is reported through onError (full provider message), retries included.
 */
const MAX_WAIT_MS = 60_000;

/** Waits after a 503 / UNAVAILABLE ("model is experiencing high demand") before the next try. */
export const OVERLOAD_DELAYS_MS = [30_000, 120_000]; // 5xx: at most 2 retries (Shayan, 2026-11-22)

/** Google's own "retry in N s" hint, from the error text (RetryInfo.retryDelay or the message). */
export function retryDelayMs(message: string): number | undefined {
  const m = /"retryDelay"\s*:\s*"([\d.]+)s"/.exec(message) ?? /retry in ([\d.]+)\s*s/i.exec(message);
  return m ? Math.ceil(Number(m[1]) * 1000) : undefined;
}

type GenerateContent = (args: unknown) => Promise<{ text?: string; usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number } }>;
/** Tests never reach a real (possibly paid) LLM by accident: under vitest a real call needs LIVE_TESTS=1.
 *  (2026-11-29: a vitest run without the test config picked up the dev .env and made 7 paid Vertex calls.) */
export function assertLiveCallAllowed(provider: string, env: NodeJS.ProcessEnv = process.env): void {
  if (env.VITEST && env.LIVE_TESTS !== "1") {
    throw new Error(`${provider}: real LLM call blocked under vitest (set LIVE_TESTS=1 for a live test, or use a fake/fixture transport)`);
  }
}

export class GeminiTransport implements LlmTransport {
  readonly name = "gemini";
  private client: InstanceType<GenAIModule["GoogleGenAI"]> | undefined;

  constructor(private readonly opts: {
    apiKey: string; textModel: string;
    /** Gemini on Vertex AI (GEMINI_BACKEND=vertex): project + location; auth = Application Default Credentials
     *  (GOOGLE_APPLICATION_CREDENTIALS, read by the SDK) or a Vertex API key. Unset = Google AI Studio. */
    vertex?: { project: string; location: string; apiKey?: string; keyFile?: string }; visionModel: string;
    /** Vertex is paid: the cap ($) and the spend so far; every call is reported to onSpend (the ledger). */
    vertexBudget?: { capUsd: number; spentUsd: () => number; onSpend: (s: { purpose: string; model: string; inputTokens: number; outputTokens: number; costUsd: number }) => void }; maxRetries?: number; baseDelayMs?: number;
    onError?: (e: LlmErrorEvent) => void;
    generateContent?: GenerateContent; // tests: a fake API
    sleep?: (ms: number) => Promise<void>; // tests: no real waiting
    /** The judge's daily quota ran out: "fallback" = judge with judgeFallbackModel until it resets; "wait" = park the shot. */
    judgeOnQuota?: "fallback" | "wait";
    judgeFallbackModel?: string;
    now?: () => number; // tests
    /** shared "model X is out until T" registry (Redis in the apps): never call a model known to be out */
    store?: ExhaustionStore;
  }) {
    if (opts.vertex) {
      if (!opts.vertex.project || !opts.vertex.location) throw new Error("GEMINI_BACKEND=vertex needs GOOGLE_CLOUD_PROJECT and GOOGLE_CLOUD_LOCATION");
    } else if (!opts.apiKey) throw new Error("GEMINI_API_KEY is not set (or use LLM_PROVIDER=fixture)");
    if (!opts.textModel || !opts.visionModel) {
      throw new Error("set GEMINI_TEXT_MODEL and GEMINI_VISION_MODEL to exact model ids from Google AI Studio");
    }
  }

  async complete(req: LlmRequest): Promise<LlmResponse> {
    if (!this.opts.generateContent) assertLiveCallAllowed("gemini");
    // pinned (golden judges, chain links) or the default text / vision model; switching between models on
    // quota is the ChainTransport's job (flash -> flash-lite -> Claude), driven by the shared registry
    return this.call(req, req.model ?? (req.purpose === "continuity" ? this.opts.visionModel : this.opts.textModel));
  }

  private async call(req: LlmRequest, model: string): Promise<LlmResponse> {
    const now = () => this.opts.now?.() ?? Date.now();
    // zero calls to a model we know is out (daily quota or the 60 s after a repeated per-minute limit)
    const budget = this.opts.vertex ? this.opts.vertexBudget : undefined;
    if (budget) {
      const spent = budget.spentUsd();
      if (spent >= budget.capUsd) throw new VertexPausedError("cap", `$${spent.toFixed(4)} of VERTEX_MAX_USD $${budget.capUsd} spent`);
    }
    const out = await this.opts.store?.until(model);
    if (out) throw new ModelExhaustedError(model, out, "marked out in the quota registry");
    const parts = [
      ...(req.images ?? []).map((img) => ({ inlineData: { mimeType: img.mimeType, data: img.data.toString("base64") } })),
      { text: req.prompt },
    ];
    const maxRetries = this.opts.maxRetries ?? 2; // 5xx / network: at most 2 retries
    const wait = this.opts.sleep ?? sleep;
    let generate = this.opts.generateContent;
    if (!generate) {
      const { GoogleGenAI } = await loadGenAI();
      this.client ??= new GoogleGenAI(genAIClientOptions(this.opts));
      const c = this.client;
      generate = (args) => c.models.generateContent(args as Parameters<typeof c.models.generateContent>[0]);
    }

    for (let attempt = 0; ; attempt++) {
      try {
        const res = await generate({
          model,
          contents: [{ role: "user", parts }],
          config: {
            systemInstruction: req.system,
            responseMimeType: "application/json",
            ...(req.jsonSchema ? { responseJsonSchema: req.jsonSchema } : {}),
            temperature: req.purpose === "continuity" ? 0 : 0.4, // the judge should give the same verdict for the same frames
            ...(isJudgePurpose(req.purpose) ? { thinkingConfig: judgeThinkingConfig(model) } : {}),
          },
        });
        const inputTokens = res.usageMetadata?.promptTokenCount ?? 0;
        // thinking tokens are billed as output
        const outputTokens = (res.usageMetadata?.candidatesTokenCount ?? 0) + ((res.usageMetadata as { thoughtsTokenCount?: number } | undefined)?.thoughtsTokenCount ?? 0);
        budget?.onSpend({ purpose: req.purpose, model, inputTokens, outputTokens, costUsd: vertexCostUsd(model, inputTokens, outputTokens) });
        return { text: res.text ?? "", inputTokens, outputTokens: res.usageMetadata?.candidatesTokenCount ?? 0, model };
      } catch (err) {
        const status = typeof (err as { status?: unknown }).status === "number" ? (err as { status: number }).status : 0;
        const message = String((err as Error).message ?? err).replaceAll(this.opts.apiKey || "\u0000", "***").replaceAll(this.opts.vertex?.apiKey || "\u0000", "***");
        if (budget && isVertexBillingError(status, message)) {
          report0(this.opts.onError, req.purpose, model, attempt, status, message);
          throw new VertexPausedError("billing", message.slice(0, 200));
        }
        const quota = status === 429 || /RESOURCE_EXHAUSTED/.test(message);
        // no answer at all (DNS down, connection reset, "fetch failed"): 3 tries with backoff, then fail (2026-11-21 outage)
        const network = !status && /fetch failed|ENOTFOUND|EAI_AGAIN|ECONNRESET|ECONNREFUSED|ETIMEDOUT|UND_ERR_|socket hang up/i.test(`${message} ${String((err as { cause?: { code?: string } }).cause?.code ?? "")}`);
        const retryable = quota || status >= 500 || network;
        const report = (e: Partial<LlmErrorEvent>) => this.opts.onError?.({ purpose: req.purpose, model, attempt, status: status || undefined, message, final: true, ...e });
        if (!retryable) { report({}); throw err; }

        const asked = retryDelayMs(message);
        if (quota) {
          // daily quota: no retry; the model is out until midnight Pacific, the caller moves on at once
          if (is429Daily(message)) {
            const until = nextPacificMidnight(now());
            await this.opts.store?.mark(model, until, "daily quota (429 RESOURCE_EXHAUSTED, per day)");
            report({});
            throw new ModelExhaustedError(model, until, "daily quota used up");
          }
          // per-minute limit: wait what Google asked (10 s if it didn't say), retry once, then out for 60 s
          if (attempt === 0) {
            const delay = asked ?? 10_000;
            report({ retryInMs: delay, final: false });
            await wait(delay);
            continue;
          }
          // out for 60 s, or longer when Google asked for longer (never retry before its own retry time)
          const until = now() + Math.max(60_000, asked ?? 0);
          await this.opts.store?.mark(model, until, "per-minute rate limit after one retry");
          report({});
          throw new ModelExhaustedError(model, until, "per-minute rate limit (quota)");
        }
        if (req.quickFail && (quota || status === 503 || /"status"\s*:\s*"UNAVAILABLE"|high demand|overloaded/i.test(message))) {
          report({}); // a fallback model takes over (Claude): no minutes of backoff
          if (quota) throw new QuotaExceededError(`Gemini quota (${model}): handing over to the fallback`, asked);
          throw err;
        }
        if (quota && asked !== undefined && asked > MAX_WAIT_MS) {
          report({}); // a daily limit: no point waiting here
          throw new QuotaExceededError(`Gemini quota reached (${model}), resumes in ~${Math.ceil(asked / 60_000)} min`, asked);
        }
        // 503 "high demand" on the free tier passes in minutes, not seconds: 30 s, 2 min, 5 min, then fail
        // (3 gallery ideas lost their plans to it on 2026-11-21)
        const overloaded = status === 503 || /"status"\s*:\s*"UNAVAILABLE"|high demand|overloaded/i.test(message);
        if (overloaded) {
          if (attempt >= OVERLOAD_DELAYS_MS.length) { report({}); throw err; }
          const delay = OVERLOAD_DELAYS_MS[attempt]!;
          report({ retryInMs: delay, final: false });
          await wait(delay);
          continue;
        }
        if (attempt >= (network ? Math.min(maxRetries, 2) : maxRetries)) {
          report({});
          if (quota) throw new QuotaExceededError(`Gemini rate limit (${model}) after ${attempt + 1} tries`, asked);
          throw err;
        }
        const exp = (this.opts.baseDelayMs ?? 2_000) * 2 ** attempt;
        const delay = asked ?? exp / 2 + Math.random() * (exp / 2);
        report({ retryInMs: delay, final: false });
        await wait(delay);
      }
    }
  }
}


/** The SDK's client options: Google AI Studio (API key) or Vertex AI (project + location; ADC or a Vertex API key). */
export function genAIClientOptions(o: { apiKey: string; vertex?: { project: string; location: string; apiKey?: string; keyFile?: string } }): Record<string, unknown> {
  if (!o.vertex) return { apiKey: o.apiKey };
  return { vertexai: true, project: o.vertex.project, location: o.vertex.location, ...(o.vertex.apiKey ? { apiKey: o.vertex.apiKey } : {}),
    ...(o.vertex.keyFile && !o.vertex.apiKey ? { googleAuthOptions: { keyFilename: o.vertex.keyFile, scopes: ["https://www.googleapis.com/auth/cloud-platform"] } } : {}) };
}

/**
 * Which Gemini backend (Shayan 2026-11-22: Vertex on a Cloud trial so flash judges every time). Read from the
 * process environment like the Claude caps (the apps' parsed env does not carry these keys).
 * GEMINI_BACKEND=vertex -> { project, location, apiKey? }; anything else -> undefined (AI Studio, unchanged).
 */
export function vertexFromEnv(env: Record<string, string | undefined> = process.env, exists: (p: string) => boolean = existsSync): { project: string; location: string; apiKey?: string; keyFile?: string } | undefined {
  if ((env.GEMINI_BACKEND ?? "").trim().toLowerCase() !== "vertex") return undefined;
  // the service-account key (never logged or committed): GOOGLE_APPLICATION_CREDENTIALS, else ~/.config/farsight/vertex.json
  const fallback = join(env.HOME ?? homedir(), ".config", "farsight", "vertex.json");
  const keyFile = env.GOOGLE_APPLICATION_CREDENTIALS || (exists(fallback) ? fallback : undefined);
  return { project: env.GOOGLE_CLOUD_PROJECT ?? "", location: env.GOOGLE_CLOUD_LOCATION || "global", ...(env.VERTEX_API_KEY ? { apiKey: env.VERTEX_API_KEY } : {}), ...(keyFile ? { keyFile } : {}) };
}

/** Judge calls (keyframe / count / clip / reference checks all go out as "continuity"; face and reference-image checks):
 * yes/no verdicts on images, where thinking tokens are billed as output and add cost, not accuracy (Shayan 2026-11-23).
 * Planner purposes (shotlist, story, script, concepts, fixplan, ...) keep the model's default thinking. */
export const JUDGE_PURPOSES: ReadonlySet<string> = new Set(["continuity", "face_check", "reference", "product_check", "crowd_check", "traffic_check", "signage_check", "text_read", "face_match"]); // WORKFLOWS_PLAN Phase 6: the realism reads, minimal thinking like product_check; // product_check: E2, ~1k thinking tokens per read without it (ledger 2026-11-24)
export const isJudgePurpose = (purpose: string) => JUDGE_PURPOSES.has(purpose);

/** The least thinking each model allows (@google/genai ThinkingConfig: "thinkingBudget 0 is DISABLED"; ranges are model
 * dependent). Gemini 3.x takes thinkingLevel (MINIMAL is its floor; thinking cannot be fully disabled there); 2.5 flash /
 * flash-lite take budget 0; 2.5 pro cannot turn thinking off, its minimum budget is 128. Never both fields at once. */
export function judgeThinkingConfig(model: string): { thinkingBudget: number } | { thinkingLevel: "MINIMAL" } {
  if (/gemini-2\.5-pro/i.test(model)) return { thinkingBudget: 128 };
  if (/gemini-2\./i.test(model)) return { thinkingBudget: 0 };
  return { thinkingLevel: "MINIMAL" }; // the SDK enum ThinkingLevel.MINIMAL (the module is loaded lazily, so the literal)
}

function report0(onError: ((e: LlmErrorEvent) => void) | undefined, purpose: string, model: string, attempt: number, status: number, message: string) {
  onError?.({ purpose, model, attempt, status: status || undefined, message, final: true });
}
