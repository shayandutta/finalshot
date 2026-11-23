import { writeFile } from "node:fs/promises";
import { createMockJob, mockPath } from "../local/jobStore";
import { PermanentError, ProviderQuotaError, type GenInput, type ProviderAdapter, type ProviderStatus } from "../types";
import type { ModalBreaker } from "./breaker";
import { breakerFor, MODAL_CONTAINER_USD_PER_SEC, MODAL_MAX_CLIP_SEC, modalCall, modalCancel } from "./modalVideo";

export const MODAL_WANCAM_MODEL_ID = "modal:wancam";
/** The moves modal/frameloop_wancam.py has a pose file for (shared WAN_CAM_MOVES; static stays on today's Wan). */
export const WANCAM_MOVES = ["push_in", "pull_out", "pan_left", "pan_right", "tilt_up", "tilt_down", "crane_up", "crane_down"] as const;
export type WanCamSize = "480p" | "720p";
/**
 * Generation seconds per output second, NOT MEASURED in this app. 480p: 4b's guess from 4a's measured 147.6 s for a
 * 3 s, 20-step CFG clip at 832x480 (+15% for VideoX-Fun) = ~57 s/s. 720p: 4a's Wan 720p at 4 steps CFG 1 = ~92 s per
 * 3 s (~23 s a step); 20 steps x 2 (CFG 5) -> ~300 s/s.
 */
export const WANCAM_GEN_SEC_PER_CLIP_SEC: Record<WanCamSize, number> = { "480p": 57, "720p": 300 };
/** Cold start (boot 45 s + ~71 GB load, guessed 160 s) + the 60 s idle minute after the last clip. NOT MEASURED. */
export const WANCAM_OVERHEAD_SEC = 45 + 160 + 60;
/** 480p area: VideoX-Fun's 832x480 (the only size run in 4b). */
const AREA_480P = 832 * 480;

export interface WanCamOptions {
  url: string; // https://<workspace>--frameloop-wancam-api.modal.run
  proxyKey: string;
  proxySecret: string;
  /** "480p" (default; the finisher upscales) or "720p" (the film size; memory and time on one H100 NOT MEASURED) */
  size?: WanCamSize;
  fetchFn?: typeof fetch;
  appName?: string;
  breaker?: ModalBreaker;
}

/** The clip size for a film size: the film's own at 720p, else ~480p of area with the film's aspect (multiples of 16). */
export function wanCamSize(width: number, height: number, size: WanCamSize = "480p"): { width: number; height: number } {
  if (size === "720p") return { width: Math.floor(width / 16) * 16, height: Math.floor(height / 16) * 16 };
  const aspect = width / height;
  const h = Math.max(16, Math.round(Math.sqrt(AREA_480P / aspect) / 16) * 16);
  return { width: Math.max(16, Math.floor((h * aspect) / 16) * 16), height: h };
}

/** The camera move a routed shot_video carries (set by the worker's wanCamRoute). */
export const wanCamMoveOf = (input: Pick<GenInput, "params">): string | undefined => {
  const m = (input.params as { wanCamMove?: unknown } | undefined)?.wanCamMove;
  return typeof m === "string" ? m : undefined;
};

/**
 * Camera-control clips: Wan2.2-Fun-A14B-Control-Camera on the user's own Modal account (modal/frameloop_wancam.py),
 * for shots whose camera preset is a WAN_CAM move with a pose file. Same contract as ModalVideoAdapter: the keyframe
 * goes in the request, the mp4 (16 fps) comes back; the shared breaker stops the app after 2 failed calls; "Cancel
 * film" cancels the call. Out of Modal credit -> ProviderQuotaError.
 */
export class ModalWanCamAdapter implements ProviderAdapter {
  readonly id = MODAL_WANCAM_MODEL_ID;
  readonly capabilities = { kind: "video" as const, imageRefs: 1, maxDurationSec: MODAL_MAX_CLIP_SEC, audio: false, pollMs: [10000, 10000, 15000] };
  private readonly opts: WanCamOptions & { breaker: ModalBreaker; size: WanCamSize };

  constructor(opts: WanCamOptions) {
    if (!opts.url || !opts.proxyKey || !opts.proxySecret) throw new Error("set MODAL_WANCAM_URL, MODAL_PROXY_KEY and MODAL_PROXY_SECRET in .env");
    this.opts = { ...opts, size: opts.size ?? "480p", breaker: breakerFor(opts, "frameloop-wancam") };
  }

  estimateCost(): number {
    return 0; // the user's own Modal credit
  }
  /** Generation only (a cold start adds ~WANCAM_OVERHEAD_SEC), NOT MEASURED. */
  estimateUsd(input: GenInput): number {
    const sec = Math.min(input.durationSec ?? 3, MODAL_MAX_CLIP_SEC);
    return Math.round(sec * WANCAM_GEN_SEC_PER_CLIP_SEC[this.opts.size] * MODAL_CONTAINER_USD_PER_SEC * 10_000) / 10_000;
  }
  describeRequest(input: GenInput) {
    const { width, height } = wanCamSize(input.width, input.height, this.opts.size);
    return { model: "wan2.2-fun-a14b-control-camera", move: wanCamMoveOf(input), prompt: input.prompt, seconds: Math.min(input.durationSec ?? 3, MODAL_MAX_CLIP_SEC), width, height, seed: input.seed };
  }

  async submit(input: GenInput): Promise<{ providerJobId: string }> {
    const keyframe = input.refImages[0];
    if (!keyframe) throw new PermanentError("image-to-video needs the keyframe");
    const d = this.describeRequest(input);
    if (!d.move || !(WANCAM_MOVES as readonly string[]).includes(d.move)) throw new PermanentError(`camera control: no pose file for move "${d.move ?? "(none)"}"`);
    const r = await modalCall(this.opts, "/submit", { method: "POST", body: JSON.stringify({ image_b64: keyframe.toString("base64"), prompt: d.prompt, seconds: d.seconds, width: d.width, height: d.height, seed: d.seed, move: d.move }) });
    return { providerJobId: String(r.call_id) };
  }

  async getStatus(providerJobId: string): Promise<ProviderStatus> {
    const r = await modalCall(this.opts, `/result/${encodeURIComponent(providerJobId)}`);
    if (r.state === "running") return { state: "running" };
    if (r.state === "failed") {
      const error = String(r.error ?? "Modal camera-control job failed");
      if (/insufficient|credit|billing|spend limit/i.test(error)) throw new ProviderQuotaError(`Modal credit used up: ${error}`);
      await this.opts.breaker.failure(error);
      return { state: "failed", error };
    }
    this.opts.breaker.success();
    const id = await createMockJob("modal");
    const file = mockPath(`${id}.mp4`);
    await writeFile(file, Buffer.from(String(r.video_b64), "base64"));
    return { state: "succeeded", outputUrl: `file://${file}`, costUsd: Number(r.usd_total ?? r.usd_gen ?? 0) };
  }

  cancel(providerJobId: string): Promise<boolean> {
    return modalCancel(this.opts, providerJobId);
  }
}
