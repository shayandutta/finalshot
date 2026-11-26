import { z } from "zod";

/**
 * Gaps #19 / #20 schemas (see videoEditRoute.ts): kept free of other imports so shotSpec / nodeTypes can use them.
 * Limits from the fal llms.txt pages read 2026-11-26 (docs/research/VIDEO_EDIT_AND_PERFORMANCE.md).
 */
export const WORLD_EDIT_LIMITS = {
  /** fal-ai/kling-video/o1/video-to-video/edit: video_url 3.0-10.05 s, 720-2160 px each side, 24-60 fps, <= 200 MB */
  minSec: 3,
  maxSec: 10.05,
  minSidePx: 720,
  maxSidePx: 2160,
  minFps: 24,
  maxFps: 60,
  maxBytes: 200 * 1024 * 1024,
  /** "Maximum 4 total (elements + reference images) when using video" */
  maxRefImages: 4,
} as const;

export const PERFORMANCE_LIMITS = {
  /** fal-ai/kling-video/v3/standard/motion-control, character_orientation "image": "10s max" */
  maxSec: 10,
  /** no minimum stated on the page: 2 s is our own floor (a shorter clip carries too little motion), UNVERIFIED */
  minSec: 2,
} as const;

/** shot_video param (set by the API only with WORLD_EDIT=1): the segment of the user's real video this shot edits. */
export const WorldEditParamSchema = z.object({
  assetId: z.string().min(1).max(80),
  assetKey: z.string().min(1).max(300),
  inSec: z.number().min(0),
  outSec: z.number().positive(),
  /** the place the world becomes (world B's location: name + description) */
  place: z.string().min(1).max(800),
});
export type WorldEditParam = z.infer<typeof WorldEditParamSchema>;

/** Per-shot input (spec.performance, set by code from the card's "Use my performance"): the user's own clip. */
export const PerformanceClipSchema = z.object({
  assetId: z.string().min(1).max(80),
  assetKey: z.string().min(1).max(300),
  inSec: z.number().min(0),
  outSec: z.number().positive(),
  /** what the clip drives: the face / head only, or the whole body (a prompt hint; the same model either way) */
  part: z.enum(["face", "body"]).default("body"),
});
export type PerformanceClip = z.infer<typeof PerformanceClipSchema>;
