// @google/genai ships as an ES module; our packages compile to CommonJS, so it is
// loaded with a dynamic import() (allowed from CommonJS) the first time it is needed.
type GenAIModule = typeof import("@google/genai", { with: { "resolution-mode": "import" } });
let genai: Promise<GenAIModule> | undefined;
const loadGenAI = () => (genai ??= import("@google/genai"));
import { QuotaExceededError, type LlmRequest, type LlmResponse, type LlmTransport } from "./types";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Gemini API free tier via the official @google/genai SDK (SPEC_ADDENDUM A3).
 * Model ids come from env; we never hard-code them. JSON output is requested
 * with responseMimeType + responseJsonSchema.
 *
 * 429 / 5xx: exponential backoff with jitter (2s, 4s, 8s ...), then give up
 * with QuotaExceededError so callers can show "resumes after reset".
 */
export class GeminiTransport implements LlmTransport {
  readonly name = "gemini";
  private client: InstanceType<GenAIModule["GoogleGenAI"]> | undefined;

  constructor(private readonly opts: { apiKey: string; textModel: string; visionModel: string; maxRetries?: number; baseDelayMs?: number }) {
    if (!opts.apiKey) throw new Error("GEMINI_API_KEY is not set (or use LLM_PROVIDER=fixture)");
    if (!opts.textModel || !opts.visionModel) {
      throw new Error("set GEMINI_TEXT_MODEL and GEMINI_VISION_MODEL to exact model ids from Google AI Studio");
    }
  }

  async complete(req: LlmRequest): Promise<LlmResponse> {
    const model = req.images?.length ? this.opts.visionModel : this.opts.textModel;
    const parts = [
      ...(req.images ?? []).map((img) => ({ inlineData: { mimeType: img.mimeType, data: img.data.toString("base64") } })),
      { text: req.prompt },
    ];
    const maxRetries = this.opts.maxRetries ?? 4;
    const { ApiError, GoogleGenAI } = await loadGenAI();
    this.client ??= new GoogleGenAI({ apiKey: this.opts.apiKey });

    for (let attempt = 0; ; attempt++) {
      try {
        const res = await this.client.models.generateContent({
          model,
          contents: [{ role: "user", parts }],
          config: {
            systemInstruction: req.system,
            responseMimeType: "application/json",
            ...(req.jsonSchema ? { responseJsonSchema: req.jsonSchema } : {}),
            temperature: 0.4,
          },
        });
        return {
          text: res.text ?? "",
          inputTokens: res.usageMetadata?.promptTokenCount ?? 0,
          outputTokens: res.usageMetadata?.candidatesTokenCount ?? 0,
          model,
        };
      } catch (err) {
        const status = err instanceof ApiError ? err.status : 0;
        const retryable = status === 429 || status >= 500;
        if (!retryable) throw err;
        if (attempt >= maxRetries) {
          if (status === 429) throw new QuotaExceededError();
          throw err;
        }
        const exp = (this.opts.baseDelayMs ?? 2_000) * 2 ** attempt;
        await sleep(exp / 2 + Math.random() * (exp / 2));
      }
    }
  }
}
