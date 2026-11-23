import { PermanentError } from "../types";
import type { ModalBreaker } from "./breaker";
import { breakerFor, modalCall, type ModalOptions } from "./modalVideo";

/** What the worker asks for: one instrumental bed as long as the film. */
export interface MusicRequest {
  caption: string;
  durationSec: number;
  bpm: number;
  seed?: number;
}

export interface MusicResult {
  bytes: Buffer;
  format: "flac";
  durationSec: number;
  bpm: number;
  /** beat and downbeat times in seconds from the start of the bed (tracked in the container) */
  beats: number[];
  downbeats: number[];
  confidence: number;
  seconds: Record<string, number>;
  cold: boolean;
  usd: number;
}

export type MusicStatus = { state: "running" } | { state: "failed"; error: string } | ({ state: "succeeded" } & MusicResult);

/** What the worker needs from a composer (a fake in tests, Modal in production). */
export interface MusicComposer {
  readonly id: string;
  submit(req: MusicRequest): Promise<string>;
  getStatus(callId: string): Promise<MusicStatus>;
  /** submit, then poll until done (or the timeout) */
  compose(req: MusicRequest): Promise<MusicResult>;
}

/** L4 + 4 cores + 16 GiB, one container second (modal.com/pricing, 2026-11-21): same box as finishing. */
export const MODAL_AUDIO_USD_PER_SEC = 0.000222 + 4 * 0.0000131 + 16 * 0.00000222;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Part 5 music on the user's own Modal account (modal/frameloop_audio.py): ACE-Step 1.5 (MIT) makes an instrumental
 * bed, the container tracks its beats. submit -> call id; getStatus -> running | failed | succeeded.
 */
export class ModalAudioAdapter implements MusicComposer {
  readonly id = "modal:audio";

  private readonly opts: Omit<ModalOptions, "model"> & { pollMs?: number; timeoutMs?: number; breaker: ModalBreaker };

  constructor(opts: Omit<ModalOptions, "model"> & { pollMs?: number; timeoutMs?: number }) {
    if (!opts.url || !opts.proxyKey || !opts.proxySecret) throw new Error("set MODAL_AUDIO_URL, MODAL_PROXY_KEY and MODAL_PROXY_SECRET in .env");
    this.opts = { ...opts, breaker: breakerFor(opts, "frameloop-audio") };
  }

  async submit(req: MusicRequest): Promise<string> {
    const body = { caption: req.caption.slice(0, 500), duration: Math.round(req.durationSec * 100) / 100, bpm: Math.round(req.bpm), seed: req.seed ?? 7 };
    const r = await modalCall(this.opts, "/submit", { method: "POST", body: JSON.stringify(body) });
    if (!r.call_id) throw new PermanentError("audio submit returned no call id");
    return String(r.call_id);
  }

  async getStatus(callId: string): Promise<MusicStatus> {
    const r = await modalCall(this.opts, `/result/${encodeURIComponent(callId)}`);
    if (r.state === "running") return { state: "running" };
    if (r.state === "failed") {
      await this.opts.breaker.failure(`music failed: ${String(r.error ?? "unknown")}`);
      return { state: "failed", error: String(r.error ?? "unknown") };
    }
    this.opts.breaker.success();
    const nums = (v: unknown) => (Array.isArray(v) ? v.map(Number).filter(Number.isFinite) : []);
    return {
      state: "succeeded",
      bytes: Buffer.from(String(r.audio_b64 ?? ""), "base64"),
      format: "flac",
      durationSec: Number(r.duration ?? 0),
      bpm: Number(r.bpm ?? 0),
      beats: nums(r.beats),
      downbeats: nums(r.downbeats),
      confidence: Number(r.confidence ?? 0),
      seconds: (r.seconds ?? {}) as Record<string, number>,
      cold: !!r.cold,
      usd: Number(r.usd_total ?? 0),
    };
  }

  async compose(req: MusicRequest): Promise<MusicResult> {
    const id = await this.submit(req);
    const deadline = Date.now() + (this.opts.timeoutMs ?? 10 * 60_000);
    for (;;) {
      const s = await this.getStatus(id);
      if (s.state === "succeeded") { const { state: _s, ...rest } = s; return rest; }
      if (s.state === "failed") throw new PermanentError(`music failed: ${s.error}`);
      if (Date.now() > deadline) throw new PermanentError("music timed out");
      await sleep(this.opts.pollMs ?? 3000);
    }
  }
}
