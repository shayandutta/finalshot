/**
 * Gaps #19 / #20: vendor-neutral interfaces for clips made FROM the user's own video (docs/research/
 * VIDEO_EDIT_AND_PERFORMANCE.md). The caller checks consent and ownership, cuts and fits the video to `limits`, and
 * falls back to the generated route on any error: an adapter only makes the call (and checks the money cap first).
 */

/** Video-to-video edit: keep the source clip's people and motion, change what the prompt says (the world). */
export interface VideoEditProvider {
  readonly id: string;
  /** the vendor's stated limits on the source video and the reference images */
  readonly limits: { minSec: number; maxSec: number; minSidePx: number; maxSidePx: number; minFps: number; maxFps: number; maxBytes: number; maxRefImages: number };
  /** $ for a source of `sec` seconds, as the vendor states it */
  usd(sec: number): number;
  /** `video` = an MP4 inside `limits`; `refImages` = @Image1.. (e.g. the new world's place plate) */
  edit(input: { video: Buffer; videoSec: number; prompt: string; refImages?: Buffer[] }): Promise<{ video: Buffer; costUsd: number; providerJobId?: string }>;
}

/** Performance transfer: a driving clip (the user's own performance) moves the character in an image. */
export interface PerformanceTransferProvider {
  readonly id: string;
  readonly limits: { minSec: number; maxSec: number; maxBytes?: number };
  usd(sec: number): number;
  /** `image` = the character (our approved keyframe); `performance` = the driving MP4 */
  transfer(input: { image: Buffer; performance: Buffer; performanceSec: number; prompt?: string }): Promise<{ video: Buffer; costUsd: number; providerJobId?: string }>;
}
