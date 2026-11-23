import { execFile } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { PermanentError, TransientError, type GenInput, type ProviderAdapter, type ProviderStatus } from "@frameloop/providers";
import { appendGeminiImageSpend, createGeminiImageApi, GeminiImageClient, GeminiImageError, geminiImageEstimateUsd, ledgerPath, vertexCap, vertexFromEnv, vertexSpentUsd } from "@frameloop/llm";

/**
 * Pipeline parity P1 (docs/PIPELINE_PARITY_PLAN.md; Shayan 2026-11-23 "go ahead with recommendations"): portraits,
 * place plates and keyframes from Gemini's image models on Vertex. Main model Gemini 3 Pro Image; on a capacity error
 * (429 / 5xx) the same image goes to Gemini 3.1 Flash Image once. klein (Modal) stays the engine when this is off.
 * Generation is synchronous (~20-60 s): submit makes the image, the job id carries the file, getStatus hands it over.
 */
export const GEMINI_IMAGE_MODEL_ID = "vertex:gemini-image";
export const GEMINI_IMAGE_NODE_TYPES = new Set(["character_sheet", "location_ref", "shot_keyframe"]);

const ASPECTS: [string, number][] = [["16:9", 16 / 9], ["9:16", 9 / 16], ["1:1", 1], ["4:3", 4 / 3], ["3:4", 3 / 4], ["3:2", 3 / 2], ["2:3", 2 / 3], ["21:9", 21 / 9]];
/** The supported aspect closest to the requested size. */
export function geminiAspect(width: number, height: number): string {
  const r = width / height;
  return ASPECTS.reduce((best, a) => (Math.abs(Math.log(a[1] / r)) < Math.abs(Math.log(best[1] / r)) ? a : best))[0];
}

export class GeminiImageAdapter implements ProviderAdapter {
  readonly id = GEMINI_IMAGE_MODEL_ID;
  readonly capabilities = { kind: "image" as const, imageRefs: 6, pollMs: [1000] };

  constructor(private readonly client: GeminiImageClient, readonly model: string, readonly fallback: string | undefined, private readonly outDir = join(tmpdir(), "frameloop-gimage")) {}

  estimateCost(): number { return 0; }
  estimateUsd(input: GenInput): number { return geminiImageEstimateUsd(this.model, Math.min(input.refImages.length, this.capabilities.imageRefs), "2K"); }

  describeRequest(input: GenInput): Record<string, unknown> {
    return { gemini: { provider: "vertex", model: this.model, ...(this.fallback ? { fallbackOn429: this.fallback } : {}), aspectRatio: geminiAspect(input.width, input.height), imageSize: "2K", refs: Math.min(input.refImages.length, this.capabilities.imageRefs), estimateUsd: this.estimateUsd(input) } };
  }

  async submit(input: GenInput): Promise<{ providerJobId: string }> {
    const req = { prompt: input.prompt, refs: input.refImages.slice(0, this.capabilities.imageRefs).map((bytes) => ({ bytes })), aspectRatio: geminiAspect(input.width, input.height) as never, imageSize: "2K" as const, item: `${input.nodeType} seed ${input.seed}` };
    let used = this.model;
    let r;
    try {
      r = await this.client.generate({ ...req, model: this.model });
    } catch (err) {
      if (!(err instanceof GeminiImageError && err.kind === "transient" && this.fallback)) throw providerError(err);
      used = this.fallback;
      try { r = await this.client.generate({ ...req, model: this.fallback }); } catch (e2) { throw providerError(e2); }
    }
    mkdirSync(this.outDir, { recursive: true });
    const file = join(this.outDir, `${Date.now()}-${input.seed}.png`);
    writeFileSync(file, await toPng(r.image));
    return { providerJobId: `gimg:${used}:${r.costUsd}:${file}` };
  }

  async getStatus(providerJobId: string): Promise<ProviderStatus> {
    const m = /^gimg:([^:]+):([\d.e-]+):(.+)$/.exec(providerJobId);
    if (!m) throw new PermanentError(`not a Gemini image job id: ${providerJobId}`);
    try { readFileSync(m[3]!, { flag: "r" }).subarray(0, 1); } catch { throw new PermanentError("Gemini image file is gone (worker restarted?): make it again"); }
    return { state: "succeeded", outputUrl: pathToFileURL(m[3]!).href, costUsd: Number(m[2]) };
  }

  async cancel(): Promise<boolean> { return false; } // synchronous: nothing left running at the provider
}

class GeminiImageTransientError extends TransientError {}
function providerError(err: unknown): unknown {
  if (!(err instanceof GeminiImageError)) return err; // VertexPausedError (cap / billing) passes through: jobs wait
  if (err.kind === "transient") return new GeminiImageTransientError(err.message);
  return new PermanentError(`Gemini image: ${err.message}`);
}

async function toPng(bytes: Buffer): Promise<Buffer> {
  if (bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return bytes;
  return new Promise((resolve, reject) => {
    const p = execFile("ffmpeg", ["-hide_banner", "-loglevel", "error", "-i", "pipe:0", "-frames:v", "1", "-f", "image2", "-c:v", "png", "pipe:1"], { encoding: "buffer", maxBuffer: 64 << 20 }, (err, stdout) => (err ? reject(err) : resolve(stdout as Buffer)));
    p.stdin?.end(bytes);
  });
}

/**
 * KEYFRAME_ENGINE=gemini on the Vertex backend -> the adapter (GEMINI_IMAGE_MODEL, default gemini-3-pro-image;
 * GEMINI_IMAGE_FALLBACK, default gemini-3.1-flash-image, "none" = no fallback); else undefined (klein on Modal).
 */
export function geminiImageAdapterFromEnv(env: Record<string, string | undefined> = process.env): GeminiImageAdapter | undefined {
  if ((env.KEYFRAME_ENGINE ?? "").trim().toLowerCase() !== "gemini") return undefined;
  const v = vertexFromEnv(env);
  if (!v) return undefined;
  const ledger = () => ledgerPath();
  const client = new GeminiImageClient({
    factory: () => createGeminiImageApi(v),
    budget: { capUsd: vertexCap(env), spentUsd: () => vertexSpentUsd(ledger()), onSpend: (s) => appendGeminiImageSpend(ledger(), s) },
  });
  const fb = (env.GEMINI_IMAGE_FALLBACK ?? "gemini-3.1-flash-image").trim();
  return new GeminiImageAdapter(client, (env.GEMINI_IMAGE_MODEL ?? "gemini-3-pro-image").trim(), fb && fb !== "none" ? fb : undefined);
}

/** Which image engine makes this node: Gemini for portraits, plates and keyframes when on (never a job already on klein). */
export function geminiImageRoute(job: { node: { type: string; modelId: string }; providerJobId?: string | null }, on: boolean): boolean {
  if (!on || !GEMINI_IMAGE_NODE_TYPES.has(job.node.type) || job.node.modelId === "upload:reference") return false;
  return !job.providerJobId || job.providerJobId.startsWith("gimg:");
}
