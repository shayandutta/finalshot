import { writeFile } from "node:fs/promises";
import { ensurePng, shrinkTo512 } from "../cloudflare/images";
import { createMockJob, mockPath } from "../local/jobStore";
import { PermanentError, ProviderQuotaError, type GenInput, type ProviderAdapter, type ProviderStatus } from "../types";
import type { ModalBreaker } from "./breaker";
import { breakerFor, modalCall, modalCancel, type ModalOptions } from "./modalVideo";

export const MODAL_IMAGE_MODEL_ID = "modal:flux2-klein-4b";
/** An L4 container second: GPU + 24 GiB + 2 cores (modal.com/pricing, 2026-11-21). */
export const MODAL_L4_USD_PER_SEC = 0.000222 + 24 * 0.00000222 + 2 * 0.0000131;
/** Seconds per 1024 px keyframe on the L4, 4 steps (re-measured by the smoke test). */
export const MODAL_KLEIN_GEN_SEC = 6;
/** A cold start (boot + load ~16 GB) plus the 30 s warm window after the last image. */
export const MODAL_KLEIN_OVERHEAD_SEC = 20 + 40 + 30;
/** An L40S container second (engine B): GPU + 32 GiB + 4 cores (modal.com/pricing, 2026-11-21). */
export const MODAL_L40S_USD_PER_SEC = 0.000542 + 32 * 0.00000222 + 4 * 0.0000131;
/** Engine B (klein base 4B, 50 steps, CFG 4) at ~2 MP: 115.7-116.4 s per image on an L40S (contact sheet row B, 2026-11-23). */
export const MODAL_KLEIN_BASE_GEN_SEC = 116;

/** Keyframe engine (Shayan 2026-11-23: row B wins): "kleinbase4b" (default) or "klein4b" (fast, the old engine). */
export function keyframeEngine(env: Record<string, string | undefined> = process.env): "kleinbase4b" | "klein4b" {
  return (env.KEYFRAME_ENGINE ?? "").trim() === "klein4b" ? "klein4b" : "kleinbase4b";
}

/** Engine B renders at max resolution: the long side 1920 px (aspect kept, multiples of 16); klein4b keeps the worker's size. */
export function engineSize(engine: string, width: number, height: number): { width: number; height: number } {
  if (engine !== "kleinbase4b") return { width, height };
  const k = 1920 / Math.max(width, height);
  return { width: Math.round((width * k) / 16) * 16, height: Math.round((height * k) / 16) * 16 };
}

/**
 * Keyframes on the user's own Modal account (A3 step 1): FLUX.2 [klein] 4B, the same open model
 * and settings Cloudflare serves (fixed 4 steps, guidance 1.0, same size and seed, up to 4 refs
 * shrunk to 512 px), so results stay comparable with the Cloudflare baseline. No daily cap; when
 * the Modal credit runs out the worker falls back to Cloudflare.
 */
export class ModalImageAdapter implements ProviderAdapter {
  readonly id = MODAL_IMAGE_MODEL_ID;
  readonly capabilities = { kind: "image" as const, imageRefs: 4, pollMs: [1500, 2000, 3000] };

  private readonly opts: Omit<ModalOptions, "model"> & { breaker: ModalBreaker };

  constructor(opts: Omit<ModalOptions, "model">) {
    if (!opts.url || !opts.proxyKey || !opts.proxySecret) throw new Error("set MODAL_VIDEO_URL, MODAL_PROXY_KEY and MODAL_PROXY_SECRET in .env");
    this.opts = { ...opts, breaker: breakerFor(opts, "frameloop-video") }; // shared with the video adapters (same app)
  }

  estimateCost(): number {
    return 0; // the user's own Modal credit
  }
  estimateUsd(): number {
    const usd = keyframeEngine() === "kleinbase4b" ? MODAL_KLEIN_BASE_GEN_SEC * MODAL_L40S_USD_PER_SEC : MODAL_KLEIN_GEN_SEC * MODAL_L4_USD_PER_SEC;
    return Math.round(usd * 100_000) / 100_000;
  }
  describeRequest(input: GenInput) {
    const engine = keyframeEngine();
    const size = engineSize(engine, input.width, input.height);
    return { model: engine, prompt: input.prompt, ...size, seed: input.seed, steps: engine === "kleinbase4b" ? 50 : 4, guidance: engine === "kleinbase4b" ? 4.0 : 1.0, refs: Math.min(input.refImages.length, 4) };
  }

  async submit(input: GenInput): Promise<{ providerJobId: string }> {
    const refs = await Promise.all(input.refImages.slice(0, 4).map(shrinkTo512)); // as Cloudflare: <= 512 px
    const r = await modalCall(this.opts, "/submit", {
      method: "POST",
      body: JSON.stringify({ model: keyframeEngine(), prompt: input.prompt, ...engineSize(keyframeEngine(), input.width, input.height), seed: input.seed, images_b64: refs.map((b) => b.toString("base64")) }),
    });
    return { providerJobId: String(r.call_id) };
  }

  async getStatus(providerJobId: string): Promise<ProviderStatus> {
    const r = await modalCall(this.opts, `/result/${encodeURIComponent(providerJobId)}`);
    if (r.state === "running") return { state: "running" };
    if (r.state === "failed") {
      const error = String(r.error ?? "Modal job failed");
      if (/insufficient|credit|billing|spend limit/i.test(error)) throw new ProviderQuotaError(`Modal credit used up: ${error}`);
      await this.opts.breaker.failure(error);
      return { state: "failed", error };
    }
    if (!r.image_b64) {
      await this.opts.breaker.failure("Modal returned no image");
      throw new PermanentError("Modal returned no image");
    }
    this.opts.breaker.success();
    const id = await createMockJob("modal");
    const file = mockPath(`${id}.png`);
    await writeFile(file, await ensurePng(Buffer.from(String(r.image_b64), "base64")));
    return { state: "succeeded", outputUrl: `file://${file}`, costUsd: Number(r.usd_total ?? 0) };
  }

  cancel(providerJobId: string): Promise<boolean> {
    return modalCancel(this.opts, providerJobId);
  }
}
