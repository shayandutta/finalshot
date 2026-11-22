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
    return Math.round(MODAL_KLEIN_GEN_SEC * MODAL_L4_USD_PER_SEC * 100_000) / 100_000;
  }
  describeRequest(input: GenInput) {
    return { model: "klein4b", prompt: input.prompt, width: input.width, height: input.height, seed: input.seed, steps: 4, guidance: 1.0, refs: Math.min(input.refImages.length, 4) };
  }

  async submit(input: GenInput): Promise<{ providerJobId: string }> {
    const refs = await Promise.all(input.refImages.slice(0, 4).map(shrinkTo512)); // as Cloudflare: <= 512 px
    const r = await modalCall(this.opts, "/submit", {
      method: "POST",
      body: JSON.stringify({ model: "klein4b", prompt: input.prompt, width: input.width, height: input.height, seed: input.seed, images_b64: refs.map((b) => b.toString("base64")) }),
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
