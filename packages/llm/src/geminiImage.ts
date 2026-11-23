// Pipeline parity P1 (docs/PIPELINE_PARITY_PLAN.md): keyframes from Gemini's image models on Vertex ("Nano Banana"),
// the engine ViMax uses for keyframes (configs: gemini-2.5-flash-image). Same auth, cap (VERTEX_MAX_USD) and ledger
// as the Gemini text client and Veo.
type GenAIModule = typeof import("@google/genai", { with: { "resolution-mode": "import" } });
let genai: Promise<GenAIModule> | undefined;
const loadGenAI = () => (genai ??= import("@google/genai"));
import { appendFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { genAIClientOptions } from "./gemini";
import { isVertexBillingError, VertexPausedError } from "./vertexSpend";

/**
 * $ per 1M tokens (input; image output). Sources (the official pricing page renders its tables with JavaScript and
 * could not be read on 2026-11-23): Google model doc "Gemini 2.5 Flash Image" (1,290 output tokens per image) +
 * third-party Vertex calculators (getmaxim.ai bifrost, 2026-11-23): 2.5 flash image $0.039/image, 3.1 flash image
 * ~$0.067/image, 3 pro image ~$0.134 per 1K/2K image, ~$0.24 per 4K. NOT CHECKED on Google's page; the cost is
 * computed from the reply's token counts, and an unknown model is priced as the dearest row.
 */
export const GEMINI_IMAGE_PRICES: Record<string, { inPerM: number; outPerM: number }> = {
  "gemini-2.5-flash-image": { inPerM: 0.3, outPerM: 30 },
  "gemini-3.1-flash-image": { inPerM: 0.5, outPerM: 60 },
  "gemini-3-pro-image": { inPerM: 2, outPerM: 120 },
};
const DEAREST = { inPerM: 2, outPerM: 120 };

export function geminiImageCostUsd(model: string, inputTokens: number, outputTokens: number): number {
  const p = GEMINI_IMAGE_PRICES[model] ?? DEAREST;
  return Math.round(((inputTokens * p.inPerM + outputTokens * p.outPerM) / 1e6) * 1e6) / 1e6;
}
/** Worst case before the call (the cap check): a 4K pro image is ~2,000 output tokens; refs ~560 tokens each. */
export function geminiImageEstimateUsd(model: string, refs: number, imageSize: string): number {
  const outTok = imageSize === "4K" ? 2000 : 1290;
  return geminiImageCostUsd(model, 600 + refs * 560, outTok);
}

export interface ImageRef { bytes: Buffer; mimeType?: string }
export interface GeminiImageRequest {
  model: string;
  prompt: string;
  refs?: ImageRef[];
  aspectRatio?: "16:9" | "9:16" | "1:1" | "4:3" | "3:2" | "21:9";
  imageSize?: "1K" | "2K" | "4K";
  /** the ledger item, e.g. "keyframe sh3" */
  item: string;
}
export interface GeminiImageResult { image: Buffer; mimeType: string; costUsd: number; inputTokens: number; outputTokens: number; text?: string }

/** The SDK call the client uses (tests pass a fake). */
export type GenerateContentFn = (args: { model: string; contents: unknown; config: Record<string, unknown> }) => Promise<{
  candidates?: { content?: { parts?: { text?: string; inlineData?: { data?: string; mimeType?: string } }[] }; finishReason?: string }[];
  usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number };
  promptFeedback?: { blockReason?: string };
}>;

export async function createGeminiImageApi(v: { project: string; location: string; apiKey?: string; keyFile?: string }): Promise<GenerateContentFn> {
  const { GoogleGenAI } = await loadGenAI();
  const ai = new GoogleGenAI(genAIClientOptions({ apiKey: "", vertex: v }));
  return (args) => ai.models.generateContent(args as Parameters<typeof ai.models.generateContent>[0]) as ReturnType<GenerateContentFn>;
}

export class GeminiImageError extends Error {
  constructor(readonly kind: "blocked" | "empty" | "transient" | "failed", message: string) {
    super(message);
    this.name = "GeminiImageError";
  }
}

export class GeminiImageClient {
  private api: Promise<GenerateContentFn> | undefined;
  constructor(private readonly opts: {
    /** tests: a fake call; real runs pass `factory` (createGeminiImageApi) */
    api?: GenerateContentFn;
    factory?: () => Promise<GenerateContentFn>;
    budget: { capUsd: number; spentUsd: () => number; onSpend: (s: { item: string; costUsd: number }) => void };
  }) {}

  private client(): Promise<GenerateContentFn> {
    if (this.opts.api) return Promise.resolve(this.opts.api);
    if (!this.opts.factory) throw new Error("GeminiImageClient needs api or factory");
    return (this.api ??= this.opts.factory());
  }

  async generate(r: GeminiImageRequest): Promise<GeminiImageResult> {
    const refs = r.refs ?? [];
    const size = r.imageSize ?? "2K";
    const est = geminiImageEstimateUsd(r.model, refs.length, size);
    const spent = this.opts.budget.spentUsd();
    if (spent + est > this.opts.budget.capUsd) throw new VertexPausedError("cap", `$${spent.toFixed(4)} spent + ~$${est.toFixed(3)} for this image would pass VERTEX_MAX_USD $${this.opts.budget.capUsd}`);
    const parts: unknown[] = [
      ...refs.map((x) => ({ inlineData: { data: x.bytes.toString("base64"), mimeType: x.mimeType ?? "image/png" } })),
      { text: r.prompt },
    ];
    const api = await this.client();
    let res: Awaited<ReturnType<GenerateContentFn>>;
    try {
      res = await api({
        model: r.model,
        contents: [{ role: "user", parts }],
        config: {
          responseModalities: ["IMAGE"],
          // 2.5 flash image has no imageSize (1K fixed); the newer ones take 1K/2K/4K
          imageConfig: { aspectRatio: r.aspectRatio ?? "16:9", ...(r.model.startsWith("gemini-2.5") ? {} : { imageSize: size }) },
        },
      });
    } catch (e) {
      const status = Number((e as { status?: number }).status ?? 0);
      const msg = (e as Error).message ?? String(e);
      if (isVertexBillingError(status, msg)) throw new VertexPausedError("billing", msg.slice(0, 300));
      throw new GeminiImageError(status >= 500 || status === 429 ? "transient" : "failed", `${status || ""} ${msg.slice(0, 400)}`.trim());
    }
    const inTok = res.usageMetadata?.promptTokenCount ?? 0;
    const outTok = res.usageMetadata?.candidatesTokenCount ?? 0;
    const costUsd = geminiImageCostUsd(r.model, inTok, outTok);
    // tokens were billed even when no image comes back: always one ledger line
    this.opts.budget.onSpend({ item: `${r.item} (${r.model}, ${inTok} in / ${outTok} out tokens)`, costUsd });
    if (res.promptFeedback?.blockReason) throw new GeminiImageError("blocked", `prompt blocked: ${res.promptFeedback.blockReason}`);
    const cand = res.candidates?.[0];
    const img = cand?.content?.parts?.find((p) => p.inlineData?.data);
    const text = cand?.content?.parts?.map((p) => p.text).filter(Boolean).join(" ") || undefined;
    if (!img?.inlineData?.data) throw new GeminiImageError("empty", `no image (finishReason ${cand?.finishReason ?? "?"})${text ? `: ${text.slice(0, 200)}` : ""}`);
    return { image: Buffer.from(img.inlineData.data, "base64"), mimeType: img.inlineData.mimeType ?? "image/png", costUsd, inputTokens: inTok, outputTokens: outTok, ...(text ? { text } : {}) };
  }
}

/** One "vertex" ledger line per image call (counted in the same VERTEX_MAX_USD cap as text and Veo). */
export function appendGeminiImageSpend(file: string, s: { item: string; costUsd: number }): void {
  mkdirSync(dirname(file), { recursive: true });
  appendFileSync(file, JSON.stringify({
    time: new Date().toISOString(), app: "vertex", item: s.item, guardUsd: null, jobUsd: Math.round(s.costUsd * 1e6) / 1e6,
    source: "tokens from the Vertex reply x GEMINI_IMAGE_PRICES (packages/llm/src/geminiImage.ts; third-party prices, NOT CHECKED on Google's page)",
  }) + "\n");
}
