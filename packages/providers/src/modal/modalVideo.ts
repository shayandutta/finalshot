import { writeFile } from "node:fs/promises";
import { createMockJob, mockPath } from "../local/jobStore";
import { NetworkDownError, NotDeployedError, PermanentError, ProviderQuotaError, TransientError, type FirstLastFrameInput, type GenInput, type ProviderAdapter, type ProviderStatus } from "../types";
/** Part 3: a morph bridge lasts 1-2 s (default 1.5 s). */
export const BRIDGE_SECONDS = 1.5;
import { modalAppNameFromUrl, modalBreaker, type ModalBreaker } from "./breaker";

export type ModalVideoModel = "ltx2" | "wan22";

export interface ModalOptions {
  url: string; // the deployed endpoint, e.g. https://<workspace>--frameloop-video-api.modal.run
  proxyKey: string;
  proxySecret: string;
  model: ModalVideoModel;
  fetchFn?: typeof fetch;
  /** the Modal app behind `url` (default: parsed from the URL) */
  appName?: string;
  /** the worker-side "2 failed calls -> stop the app" guard (default: one shared per app, stopping via MODAL_CLI) */
  breaker?: ModalBreaker;
}

/** The breaker for an endpoint: the one passed in, else the shared one for its app. */
export function breakerFor(opts: { url: string; appName?: string; breaker?: ModalBreaker }, fallbackApp: string): ModalBreaker {
  return opts.breaker ?? modalBreaker(opts.appName ?? modalAppNameFromUrl(opts.url) ?? fallbackApp);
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

/** Network errors where the request never reached Modal, so even a POST is safe to send again. */
const NEVER_CONNECTED = new Set(["ENOTFOUND", "EAI_AGAIN", "ECONNREFUSED", "ENETUNREACH", "EHOSTUNREACH", "UND_ERR_CONNECT_TIMEOUT"]);
/** Waits before the 2nd and 3rd try of a call that failed on the network (a DNS blip or a sleeping Mac). */
export const MODAL_NETWORK_RETRY_MS = [5_000, 20_000];

function retryable(err: unknown, method: string): boolean {
  const code = (err as { cause?: { code?: string } }).cause?.code;
  // GET (status) is always safe to repeat; a POST (submit) only when it never connected, so no GPU job was started
  return method === "GET" || (code !== undefined && NEVER_CONNECTED.has(code));
}

/** One authenticated call to the deployed Modal endpoint; credit/limit errors become ProviderQuotaError.
 *  Network failures are tried up to 3 times (5 s, 20 s) before they become a TransientError.
 *  With a breaker: refused at once when the app was stopped; a 5xx counts as a failed call (network
 *  errors on our side do not). */
export async function modalCall(
  opts: Pick<ModalOptions, "url" | "proxyKey" | "proxySecret" | "fetchFn"> & { retryDelaysMs?: number[]; breaker?: ModalBreaker },
  path: string,
  init: RequestInit = {},
): Promise<Record<string, unknown>> {
  opts.breaker?.check();
  const delays = opts.retryDelaysMs ?? MODAL_NETWORK_RETRY_MS;
  const method = (init.method ?? "GET").toUpperCase();
  let res: Response | undefined;
  for (let attempt = 0; !res; attempt++) {
    try {
      res = await (opts.fetchFn ?? fetch)(`${opts.url.replace(/\/$/, "")}${path}`, {
        ...init,
        headers: { "Content-Type": "application/json", "Modal-Key": opts.proxyKey, "Modal-Secret": opts.proxySecret, ...init.headers },
      });
    } catch (err) {
      if (attempt >= delays.length || !retryable(err, method)) {
        // name the network cause (ECONNRESET, UND_ERR_SOCKET, ...): "fetch failed" alone hid why finishing failed
        const code = (err as { cause?: { code?: string } }).cause?.code;
        const msg = `Modal request failed: ${(err as Error).message}${code ? ` (${code})` : ""}`;
        // never connected after all tries: our network is down (nothing started) -> the job pauses, not fails
        if (code !== undefined && NEVER_CONNECTED.has(code)) throw new NetworkDownError(msg, code);
        throw new TransientError(msg);
      }
      await new Promise((r) => setTimeout(r, delays[attempt]));
    }
  }
  const text = await res.text();
  if (res.status === 402 || /insufficient|out of credit|billing|spend limit/i.test(text)) throw new ProviderQuotaError(`Modal credit used up: ${text.slice(0, 200)}`);
  if (res.status === 429) throw new ProviderQuotaError("Modal rate limit");
  if (res.status >= 500) {
    await opts.breaker?.failure(`Modal ${res.status}: ${text.slice(0, 200)}`);
    throw new TransientError(`Modal ${res.status}: ${text.slice(0, 200)}`);
  }
  if (!res.ok) throw new PermanentError(`Modal ${res.status}: ${text.slice(0, 200)}`);
  return JSON.parse(text) as Record<string, unknown>;
}

/**
 * "Cancel film": POST /cancel/{call_id} on the deployed app (modal.FunctionCall.cancel()). Never throws and never
 * counts toward the breaker (no retries either): an app deployed before the endpoint existed answers 404 -> false,
 * and the guard's execution timeout still bounds that call.
 */
export async function modalCancel(opts: Pick<ModalOptions, "url" | "proxyKey" | "proxySecret" | "fetchFn">, callId: string): Promise<boolean> {
  try {
    const r = await modalCall({ url: opts.url, proxyKey: opts.proxyKey, proxySecret: opts.proxySecret, fetchFn: opts.fetchFn, retryDelaysMs: [] }, `/cancel/${encodeURIComponent(callId)}`, { method: "POST" });
    return r.cancelled === true;
  } catch {
    return false;
  }
}

/**
 * Image-to-video on the user's own Modal account (modal/frameloop_video.py). The keyframe goes in
 * the request, the mp4 comes back in the response: no public storage needed. Proxy-auth headers
 * protect the endpoint. Out of Modal credit -> ProviderQuotaError (the caller falls back to the living still).
 */
export class ModalVideoAdapter implements ProviderAdapter {
  readonly id: string;
  readonly capabilities = { kind: "video" as const, imageRefs: 1, maxDurationSec: 10, audio: true, pollMs: [5000, 5000, 10000] };
  private readonly opts: ModalOptions & { breaker: ModalBreaker };

  constructor(opts: ModalOptions) {
    if (!opts.url || !opts.proxyKey || !opts.proxySecret) throw new Error("set MODAL_VIDEO_URL, MODAL_PROXY_KEY and MODAL_PROXY_SECRET in .env");
    this.opts = { ...opts, breaker: breakerFor(opts, "frameloop-video") };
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

  /** Part 3 morph: what a Wan first-last-frame bridge request WILL send (for the job record and the Modal side). */
  describeFirstLastFrame(input: FirstLastFrameInput) {
    return { model: "wan2.2-flf2v", prompt: input.prompt, seconds: Math.min(Math.max(input.durationSec ?? BRIDGE_SECONDS, 1), 2), width: input.width, height: input.height, seed: input.seed };
  }

  /**
   * Part 3 morph bridge (Wan2.2 first-last-frame on the deployed video app's /submit_flf; Shayan 2026-11-23: deploy
   * approved, cap $1 for the first test). Same weights as the clips (Wan2.2 I2V A14B + Lightning, Apache-2.0); bridges
   * stay OFF in films until MORPH_BRIDGES is turned on.
   */
  async submitFirstLastFrame(input: FirstLastFrameInput): Promise<{ providerJobId: string }> {
    const d = this.describeFirstLastFrame(input);
    const r = await modalCall(this.opts, "/submit_flf", { method: "POST", body: JSON.stringify({ prompt: d.prompt, seconds: d.seconds, width: d.width, height: d.height, seed: d.seed, first_b64: input.first.toString("base64"), last_b64: input.last.toString("base64") }) });
    return { providerJobId: String(r.call_id) };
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
      await this.opts.breaker.failure(error);
      return { state: "failed", error };
    }
    this.opts.breaker.success();
    const id = await createMockJob("modal");
    const file = mockPath(`${id}.mp4`);
    await writeFile(file, Buffer.from(String(r.video_b64), "base64"));
    return { state: "succeeded", outputUrl: `file://${file}`, costUsd: Number(r.usd_total ?? r.usd_gen ?? 0) }; // generation + its share of a cold start
  }

  cancel(providerJobId: string): Promise<boolean> {
    return modalCancel(this.opts, providerJobId);
  }
}
