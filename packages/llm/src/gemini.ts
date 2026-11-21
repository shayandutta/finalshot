// @google/genai ships as an ES module; our packages compile to CommonJS, so it is
// loaded with a dynamic import() (allowed from CommonJS) the first time it is needed.
type GenAIModule = typeof import("@google/genai", { with: { "resolution-mode": "import" } });
let genai: Promise<GenAIModule> | undefined;
const loadGenAI = () => (genai ??= import("@google/genai"));
import { QuotaExceededError, type LlmErrorEvent, type LlmRequest, type LlmResponse, type LlmTransport } from "./types";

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
export const OVERLOAD_DELAYS_MS = [30_000, 120_000, 300_000];

/** Google's own "retry in N s" hint, from the error text (RetryInfo.retryDelay or the message). */
export function retryDelayMs(message: string): number | undefined {
  const m = /"retryDelay"\s*:\s*"([\d.]+)s"/.exec(message) ?? /retry in ([\d.]+)\s*s/i.exec(message);
  return m ? Math.ceil(Number(m[1]) * 1000) : undefined;
}

type GenerateContent = (args: unknown) => Promise<{ text?: string; usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number } }>;
export class GeminiTransport implements LlmTransport {
  readonly name = "gemini";
  private client: InstanceType<GenAIModule["GoogleGenAI"]> | undefined;

  constructor(private readonly opts: {
    apiKey: string; textModel: string; visionModel: string; maxRetries?: number; baseDelayMs?: number;
    onError?: (e: LlmErrorEvent) => void;
    generateContent?: GenerateContent; // tests: a fake API
    sleep?: (ms: number) => Promise<void>; // tests: no real waiting
    /** The judge's daily quota ran out: "fallback" = judge with judgeFallbackModel until it resets; "wait" = park the shot. */
    judgeOnQuota?: "fallback" | "wait";
    judgeFallbackModel?: string;
    now?: () => number; // tests
  }) {
    if (!opts.apiKey) throw new Error("GEMINI_API_KEY is not set (or use LLM_PROVIDER=fixture)");
    if (!opts.textModel || !opts.visionModel) {
      throw new Error("set GEMINI_TEXT_MODEL and GEMINI_VISION_MODEL to exact model ids from Google AI Studio");
    }
  }

  /** Until when the judge model's daily quota is used up (then we use the fallback, or wait). */
  private judgeBlockedUntil = 0;

  async complete(req: LlmRequest): Promise<LlmResponse> {
    if (req.model) return this.call(req, req.model); // pinned: no fallback
    if (req.purpose !== "continuity") return this.call(req, this.opts.textModel);
    const now = this.opts.now?.() ?? Date.now();
    const fallback = this.opts.judgeOnQuota !== "wait" && this.opts.judgeFallbackModel && this.opts.judgeFallbackModel !== this.opts.visionModel ? this.opts.judgeFallbackModel : null;
    // the strong judge is out of quota for today: go straight to the fallback until it resets
    if (fallback && now < this.judgeBlockedUntil) return this.call(req, fallback);
    try {
      return await this.call(req, this.opts.visionModel);
    } catch (err) {
      if (!(err instanceof QuotaExceededError)) throw err;
      // daily limit (Google's hint), or "unknown": try the strong judge again in 30 min
      this.judgeBlockedUntil = now + (err.retryAfterMs ?? 30 * 60_000);
      if (!fallback) throw err;
      this.opts.onError?.({ purpose: req.purpose, model: this.opts.visionModel, attempt: 0, status: 429, message: `judge quota used up until ${new Date(this.judgeBlockedUntil).toISOString()}; judging with ${fallback} (weaker) until then`, final: false });
      return this.call(req, fallback);
    }
  }

  private async call(req: LlmRequest, model: string): Promise<LlmResponse> {
    const parts = [
      ...(req.images ?? []).map((img) => ({ inlineData: { mimeType: img.mimeType, data: img.data.toString("base64") } })),
      { text: req.prompt },
    ];
    const maxRetries = this.opts.maxRetries ?? 4;
    const wait = this.opts.sleep ?? sleep;
    let generate = this.opts.generateContent;
    if (!generate) {
      const { GoogleGenAI } = await loadGenAI();
      this.client ??= new GoogleGenAI({ apiKey: this.opts.apiKey });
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
          },
        });
        return {
          text: res.text ?? "",
          inputTokens: res.usageMetadata?.promptTokenCount ?? 0,
          outputTokens: res.usageMetadata?.candidatesTokenCount ?? 0,
          model,
        };
      } catch (err) {
        const status = typeof (err as { status?: unknown }).status === "number" ? (err as { status: number }).status : 0;
        const message = String((err as Error).message ?? err).replaceAll(this.opts.apiKey, "***");
        const quota = status === 429 || /RESOURCE_EXHAUSTED/.test(message);
        // no answer at all (DNS down, connection reset, "fetch failed"): 3 tries with backoff, then fail (2026-11-21 outage)
        const network = !status && /fetch failed|ENOTFOUND|EAI_AGAIN|ECONNRESET|ECONNREFUSED|ETIMEDOUT|UND_ERR_|socket hang up/i.test(`${message} ${String((err as { cause?: { code?: string } }).cause?.code ?? "")}`);
        const retryable = quota || status >= 500 || network;
        const report = (e: Partial<LlmErrorEvent>) => this.opts.onError?.({ purpose: req.purpose, model, attempt, status: status || undefined, message, final: true, ...e });
        if (!retryable) { report({}); throw err; }

        const asked = retryDelayMs(message);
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
