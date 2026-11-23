import { PermanentError, TransientError } from "../types";
import type { ModalBreaker } from "./breaker";
import { breakerFor, modalCall, type ModalOptions } from "./modalVideo";

/** One shot inside the assembled film, in film (24 fps) frames, with the clip's own frame rate. */
export interface FilmSegment {
  frames: number;
  srcFps: number;
  srcFrames?: number;
  /** the editor's speed change on this shot (0.5 = half speed); the finisher retimes from the real source frames */
  speed?: number;
  /** film frames into the shot where this segment starts (the part after a dissolve's overlap) */
  offset?: number;
  /** GRADE_V3: this shot's place look (golden | blue_dusk | overcast | neon_night | neutral) */
  look?: PlaceLook;
}

export type PlaceLook = "golden" | "blue_dusk" | "overcast" | "neon_night" | "neutral";

export interface FinishResult {
  bytes: Buffer;
  /** seconds per stage as measured in the container (decode, interpolate, upscale, grade, encode, total) */
  seconds: Record<string, number>;
  size: [number, number];
  interpolatedFrames: number;
  cold: boolean;
  usd: number;
}

/** What the worker needs from a finisher (a fake in tests, Modal in production). */
export interface FinishOptions {
  /** upscale to 1080p; off by default (the look review found faces waxy), smoothing + grade ship alone */
  upscale?: boolean;
  upscaler?: "x2plus" | "general" | "lanczos";
  /** lanczos only: mild luma unsharp strength (0 = off) */
  unsharp?: number;
  /** FINISH_MOTION_BLUR: RIFE to 48 fps, pairs blended to 24 fps (180-degree shutter), every source conformed */
  motionBlur?: boolean;
  /** GRADE_V3: contrast-preserving grade, black point kept, one look per place (segments carry `look`) */
  gradeV3?: boolean;
}

export interface FilmFinisher {
  readonly id: string;
  finish(film: Buffer, segments: FilmSegment[], options?: FinishOptions): Promise<FinishResult>;
}

/** L4 + 4 cores + 16 GiB, one container second (modal.com/pricing, 2026-11-21). */
export const MODAL_FINISH_USD_PER_SEC = 0.000222 + 4 * 0.0000131 + 16 * 0.00000222;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * A7 finishing on the user's own Modal account (modal/frameloop_finish.py): Real-ESRGAN to 1080p
 * (standard sizes, minimal centre crop; 1.5x path for 720p), Practical-RIFE to 24 fps per shot, one generated grade
 * LUT, audio kept. Submit, then poll until done (or `timeoutMs`).
 */
export class ModalFinishAdapter implements FilmFinisher {
  readonly id = "modal:finish";

  private readonly opts: Omit<ModalOptions, "model"> & { pollMs?: number; timeoutMs?: number; submitRetryMs?: number; breaker: ModalBreaker };

  /** submitRetryMs: the wait before the one resend of a submit whose upload dropped (default 10 s) */
  constructor(opts: Omit<ModalOptions, "model"> & { pollMs?: number; timeoutMs?: number; submitRetryMs?: number }) {
    if (!opts.url || !opts.proxyKey || !opts.proxySecret) throw new Error("set MODAL_FINISH_URL, MODAL_PROXY_KEY and MODAL_PROXY_SECRET in .env");
    this.opts = { ...opts, breaker: breakerFor(opts, "frameloop-finish") };
  }

  async finish(film: Buffer, segments: FilmSegment[], options: FinishOptions = {}): Promise<FinishResult> {
    const body = {
      video_b64: film.toString("base64"),
      segments: segments.map((s) => ({ frames: s.frames, src_fps: s.srcFps, src_frames: s.srcFrames ?? null, ...(s.speed && s.speed !== 1 ? { speed: s.speed } : {}), ...(s.offset ? { offset: s.offset } : {}), ...(options.gradeV3 && s.look ? { look: s.look } : {}) })),
      short_edge: 1080,
      fps: 24,
      upscale: options.upscale ?? false,
      ...(options.upscaler ? { upscaler: options.upscaler } : {}),
      ...(options.unsharp ? { unsharp: options.unsharp } : {}),
      ...(options.motionBlur ? { motion_blur: true } : {}),
      ...(options.gradeV3 ? { grade_v3: true } : {}),
    };
    const submit = () => modalCall(this.opts, "/submit", { method: "POST", body: JSON.stringify(body) });
    let submitted: Record<string, unknown>;
    try {
      submitted = await submit();
    } catch (err) {
      // retry once after a network drop (2026-11-22 Desert Sunset: the upload broke mid-body, Modal answered the
      // truncated JSON with 400, no finish job ran). Worst case a 2nd finish job runs (CPU/L4 seconds, cents).
      if (!(err instanceof TransientError) || !/^Modal request failed/.test(err.message)) throw err;
      await sleep(this.opts.submitRetryMs ?? 10_000);
      submitted = await submit();
    }
    const { call_id } = submitted;
    const deadline = Date.now() + (this.opts.timeoutMs ?? 15 * 60_000);
    for (;;) {
      const r = await modalCall(this.opts, `/result/${encodeURIComponent(String(call_id))}`);
      if (r.state === "succeeded") {
        this.opts.breaker.success();
        return {
          bytes: Buffer.from(String(r.video_b64), "base64"),
          seconds: (r.seconds ?? {}) as Record<string, number>,
          size: (r.size ?? [0, 0]) as [number, number],
          interpolatedFrames: Number(r.interpolated_frames ?? 0),
          cold: !!r.cold,
          usd: Number(r.usd_total ?? 0),
        };
      }
      if (r.state === "failed") {
        await this.opts.breaker.failure(`finish failed: ${String(r.error ?? "unknown")}`);
        throw new PermanentError(`finish failed: ${String(r.error ?? "unknown")}`);
      }
      if (Date.now() > deadline) throw new PermanentError("finish timed out");
      await sleep(this.opts.pollMs ?? 5000);
    }
  }
}
