import { writeFile } from "node:fs/promises";
import { createMockJob, mockPath } from "../local/jobStore";
import { PermanentError, ProviderQuotaError, TransientError, type GenInput, type ProviderAdapter, type ProviderStatus } from "../types";

export type ModalVideoModel = "ltx2" | "wan22";

export interface ModalOptions {
  url: string; // the deployed endpoint, e.g. https://<workspace>--frameloop-video-api.modal.run
  proxyKey: string;
  proxySecret: string;
  model: ModalVideoModel;
  fetchFn?: typeof fetch;
}

/** H100 on Modal (modal.com/pricing, 2026-11-20). */
export const MODAL_H100_USD_PER_SEC = 0.001097;
/** One container second as billed: H100 + 96 GB memory (bake-off billing report, 2026-11-20). */
export const MODAL_CONTAINER_USD_PER_SEC = 0.00123;
/** Generation seconds per output second at 720p, measured in the bake-off (Wan ~125 s, LTX-2 ~65 s per 5 s clip). */
export const MODAL_GEN_SEC_PER_CLIP_SEC: Record<ModalVideoModel, number> = { ltx2: 13, wan22: 25 };
/** A cold start (boot + load, Wan 72 s / LTX-2 32 s measured) plus the 60 s idle minute after the last clip. */
export const MODAL_OVERHEAD_SEC: Record<ModalVideoModel, number> = { ltx2: 45 + 32 + 60, wan22: 45 + 72 + 60 };
/** Longest clip we ask for: Wan2.2 A14B is trained on 81 frames at 16 fps. */
export const MODAL_MAX_CLIP_SEC = 5;

/** One authenticated call to the deployed Modal endpoint; credit/limit errors become ProviderQuotaError. */
export async function modalCall(opts: Pick<ModalOptions, "url" | "proxyKey" | "proxySecret" | "fetchFn">, path: string, init: RequestInit = {}): Promise<Record<string, unknown>> {
  let res: Response;
  try {
    res = await (opts.fetchFn ?? fetch)(`${opts.url.replace(/\/$/, "")}${path}`, {
      ...init,
      headers: { "Content-Type": "application/json", "Modal-Key": opts.proxyKey, "Modal-Secret": opts.proxySecret, ...init.headers },
    });
  } catch (err) {
    throw new TransientError(`Modal request failed: ${(err as Error).message}`);
  }
  const text = await res.text();
  if (res.status === 402 || /insufficient|out of credit|billing|spend limit/i.test(text)) throw new ProviderQuotaError(`Modal credit used up: ${text.slice(0, 200)}`);
  if (res.status === 429) throw new ProviderQuotaError("Modal rate limit");
  if (res.status >= 500) throw new TransientError(`Modal ${res.status}: ${text.slice(0, 200)}`);
  if (!res.ok) throw new PermanentError(`Modal ${res.status}: ${text.slice(0, 200)}`);
  return JSON.parse(text) as Record<string, unknown>;
}

/**
 * Image-to-video on the user's own Modal account (modal/frameloop_video.py). The keyframe goes in
 * the request, the mp4 comes back in the response: no public storage needed. Proxy-auth headers
 * protect the endpoint. Out of Modal credit -> ProviderQuotaError (the caller falls back to Kaggle).
 */
export class ModalVideoAdapter implements ProviderAdapter {
  readonly id: string;
  readonly capabilities = { kind: "video" as const, imageRefs: 1, maxDurationSec: 10, audio: true, pollMs: [5000, 5000, 10000] };

  constructor(private readonly opts: ModalOptions) {
    if (!opts.url || !opts.proxyKey || !opts.proxySecret) throw new Error("set MODAL_VIDEO_URL, MODAL_PROXY_KEY and MODAL_PROXY_SECRET in .env");
    this.id = `modal:${opts.model}`;
  }

  estimateCost(): number {
    return 0; // the user's own Modal credit, not ours
  }
  estimateUsd(input: GenInput): number {
    return Math.round(Math.min(input.durationSec ?? 5, MODAL_MAX_CLIP_SEC) * MODAL_GEN_SEC_PER_CLIP_SEC[this.opts.model] * MODAL_CONTAINER_USD_PER_SEC * 10_000) / 10_000;
  }
  describeRequest(input: GenInput) {
    return { model: this.opts.model, prompt: input.prompt, seconds: Math.min(input.durationSec ?? 5, MODAL_MAX_CLIP_SEC), width: input.width, height: input.height, seed: input.seed };
  }

  async submit(input: GenInput): Promise<{ providerJobId: string }> {
    const keyframe = input.refImages[0];
    if (!keyframe) throw new PermanentError("image-to-video needs the keyframe");
    const r = await modalCall(this.opts, "/submit", { method: "POST", body: JSON.stringify({ ...this.describeRequest(input), image_b64: keyframe.toString("base64") }) });
    return { providerJobId: String(r.call_id) };
  }

  async getStatus(providerJobId: string): Promise<ProviderStatus> {
    const r = await modalCall(this.opts, `/result/${encodeURIComponent(providerJobId)}`);
    if (r.state === "running") return { state: "running" };
    if (r.state === "failed") {
      const error = String(r.error ?? "Modal job failed");
      if (/insufficient|credit|billing|spend limit/i.test(error)) throw new ProviderQuotaError(`Modal credit used up: ${error}`);
      return { state: "failed", error };
    }
    const id = await createMockJob("modal");
    const file = mockPath(`${id}.mp4`);
    await writeFile(file, Buffer.from(String(r.video_b64), "base64"));
    return { state: "succeeded", outputUrl: `file://${file}`, costUsd: Number(r.usd_total ?? r.usd_gen ?? 0) }; // generation + its share of a cold start
  }
}
