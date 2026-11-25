import { KLING_LIPSYNC_LIMITS, klingLipSyncUsd, syncLipSyncUsd } from "@frameloop/shared";
import { z } from "zod";
import type { LipSyncCapabilities, LipSyncInput, LipSyncMismatch, LipSyncProvider } from "../speech/types";
import { PermanentError } from "../types";
import { falResult, falStatus, falSubmit, type FalAuth } from "./queue";
import { seedanceRefusal } from "./seedance";
import { checkFalBudget, type FalBudget } from "./spend";
import { falDownload, falUpload } from "./storage";

/**
 * Lip sync on fal (lip-sync stream, Shayan 2026-11-26). Both re-render the mouth of an EXISTING clip to the user's own
 * recorded voice (input "video"); schemas from the fal llms.txt pages (read 2026-11-26):
 * - fal-ai/kling-video/lipsync/audio-to-video {video_url, audio_url}: $0.014 per input video second, billed in 5 s
 *   blocks rounded up; video 2-10 s, .mp4, <= 100 MB, 720p/1080p (each side 720-1920 px); audio 2-60 s, <= 5 MB.
 * - fal-ai/sync-lipsync/v2 {video_url, audio_url, model "lipsync-2" | "lipsync-2-pro", sync_mode}: $3 per minute.
 * The clip and the voice slice go up to fal's CDN first (falUpload). Every call checks the fal cap (FAL_MAX_USD) first;
 * a content refusal is a PermanentError with a clear message (the caller keeps the unsynced clip).
 */
export const KLING_LIPSYNC_MODEL = "fal-ai/kling-video/lipsync/audio-to-video";
export const SYNC_LIPSYNC_MODEL = "fal-ai/sync-lipsync/v2";

const Result = z.object({ video: z.object({ url: z.string().url() }) }).passthrough();

export interface LipSyncCall {
  /** seconds of the clip sent (Kling bills its 5 s blocks, Sync per minute) */
  videoSec: number;
  /** seconds of the audio sent */
  audioSec: number;
}

/** Poll options (tests pass sleepMs 0). */
export interface FalPoll { sleepMs?: number; timeoutMs?: number }

abstract class FalLipSync implements LipSyncProvider {
  abstract readonly id: string;
  abstract readonly capabilities: LipSyncCapabilities;
  protected abstract readonly model: string;
  constructor(protected readonly auth: FalAuth, protected readonly budget?: FalBudget, protected readonly poll: FalPoll = {}) {}

  abstract usd(videoSec: number): number;
  protected abstract body(videoUrl: string, audioUrl: string, input: LipSyncInput): Record<string, unknown>;

  /** `input.video` is the clip (mp4), `input.audio` the slice (wav); `call` gives their lengths for the price. */
  async sync(input: LipSyncInput & { call?: LipSyncCall }): Promise<{ video: Buffer; costUsd?: number; providerJobId?: string }> {
    if (!input.video?.length) throw new PermanentError(`${this.id}: no clip to lip-sync`);
    if (!input.audio.length) throw new PermanentError(`${this.id}: no voice audio`);
    const videoSec = input.call?.videoSec ?? 5;
    const usd = this.usd(videoSec);
    checkFalBudget(this.budget, usd);
    const [videoUrl, audioUrl] = await Promise.all([
      falUpload(this.auth, input.video, "video/mp4", "clip.mp4"),
      falUpload(this.auth, input.audio, "audio/wav", "voice.wav"),
    ]);
    let jobId: string;
    try {
      jobId = await falSubmit(this.auth, this.model, this.body(videoUrl, audioUrl, input));
    } catch (err) {
      throw this.refusal(err as Error);
    }
    const started = Date.now();
    for (;;) {
      const s = await falStatus(this.auth, jobId);
      if (s.status === "COMPLETED") {
        if (s.error) throw this.refusal(new Error(`fal: ${s.error}`));
        let raw: unknown;
        try { raw = await falResult(this.auth, jobId); } catch (err) { throw this.refusal(err as Error); }
        const parsed = Result.safeParse(raw);
        if (!parsed.success) throw new PermanentError(`${this.id}: fal returned no video`);
        return { video: await falDownload(parsed.data.video.url, this.auth.fetchFn), costUsd: usd, providerJobId: jobId };
      }
      if (Date.now() - started > (this.poll.timeoutMs ?? 10 * 60_000)) throw new PermanentError(`${this.id}: no result after ${Math.round((this.poll.timeoutMs ?? 600_000) / 60_000)} min`);
      await new Promise((r) => setTimeout(r, this.poll.sleepMs ?? 5000));
    }
  }

  private refusal(err: Error): Error {
    const r = seedanceRefusal(err.message);
    return r ? new PermanentError(r.replace(/^Seedance refused this shot/, `${this.id} refused this lip sync`)) : err;
  }
}

/** The cheap default: a 5 s shot is $0.07. The caller meets the size rule (pickLipSync / klingScale) before calling. */
export class KlingLipSync extends FalLipSync {
  readonly id = `fal:${KLING_LIPSYNC_MODEL}`;
  protected readonly model = KLING_LIPSYNC_MODEL;
  readonly capabilities: LipSyncCapabilities = { input: "video", maxSourceSec: KLING_LIPSYNC_LIMITS.maxSec, maxAudioSec: KLING_LIPSYNC_LIMITS.maxAudioSec, requiresSpeakingMotion: false, billing: { unit: "block5s", usd: 0.07 }, mismatch: ["cut_off"] };
  usd(videoSec: number): number {
    return klingLipSyncUsd(videoSec);
  }
  protected body(videoUrl: string, audioUrl: string): Record<string, unknown> {
    return { video_url: videoUrl, audio_url: audioUrl };
  }
}

/** The fallback for clips outside Kling's 2-10 s window (lipsync-2; lipsync-2-pro costs 5/3 as much). */
export class SyncLipSync extends FalLipSync {
  readonly id = `fal:${SYNC_LIPSYNC_MODEL}`;
  protected readonly model = SYNC_LIPSYNC_MODEL;
  readonly capabilities: LipSyncCapabilities = { input: "video", maxSourceSec: 300, maxAudioSec: 300, requiresSpeakingMotion: false, billing: { unit: "minute", usd: 3 }, mismatch: ["cut_off", "loop", "bounce", "silence", "remap"] };
  constructor(auth: FalAuth, budget?: FalBudget, poll?: FalPoll, private readonly variant: "lipsync-2" | "lipsync-2-pro" = "lipsync-2") {
    super(auth, budget, poll);
  }
  usd(videoSec: number): number {
    return syncLipSyncUsd(videoSec, this.variant);
  }
  protected body(videoUrl: string, audioUrl: string, input: LipSyncInput): Record<string, unknown> {
    const mode: LipSyncMismatch = input.mismatch && this.capabilities.mismatch.includes(input.mismatch) ? input.mismatch : "cut_off";
    return { video_url: videoUrl, audio_url: audioUrl, model: this.variant, sync_mode: mode };
  }
}
