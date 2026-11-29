/**
 * USD pricing for paid providers (from fal / OpenAI docs, 2026-11).
 * fal Seedance bills tokens = width x height x seconds x 24 / 1024; audio is free.
 * OpenAI gpt-image-2: per-image estimates for medium quality; actual cost comes
 * from the usage the API returns. Re-check these when providers change prices.
 */
export const SEEDANCE_PER_KTOK: Record<string, number> = {
  "bytedance/seedance-2.0/fast/image-to-video": 0.0112, // 720p = $0.2419/s
  "bytedance/seedance-2.0/fast/text-to-video": 0.0112,
  "bytedance/seedance-2.0/fast/reference-to-video": 0.0112,
  "bytedance/seedance-2.0/image-to-video": 0.014, // 720p = $0.3034/s
  "bytedance/seedance-2.0/text-to-video": 0.014,
  "bytedance/seedance-2.0/reference-to-video": 0.014, // fal llms.txt, read 2026-11-26
  "bytedance/seedance-2.0/mini/image-to-video": 0.007, // 720p = $0.1512/s (fal llms.txt, 2026-11-26)
};

/**
 * Video references bill at a lower rate (fal reference-to-video llms.txt, 2026-11-26: $0.0086016 vs $0.014 per 1k tokens);
 * image references do not change the rate. Applied to the fast tier too (NOT CHECKED: fal lists no fast figure).
 */
export const SEEDANCE_VIDEO_REF_FACTOR = 0.0086016 / 0.014;

export type SeedanceResolution = "480p" | "720p" | "1080p";

/** Output pixels Seedance renders for a resolution + aspect ratio. */
export function seedanceDims(resolution: SeedanceResolution, aspect: string): { width: number; height: number } {
  const short = resolution === "480p" ? 480 : resolution === "720p" ? 720 : 1080;
  const long = resolution === "480p" ? 854 : resolution === "720p" ? 1280 : 1920;
  if (aspect === "9:16") return { width: short, height: long };
  if (aspect === "1:1") return { width: short, height: short };
  return { width: long, height: short };
}

/**
 * fal bills tokens = width x height x (input video s + output s) x 24 / 1024 (fal llms.txt): reference VIDEOS count their
 * seconds too, at the lower video-reference rate.
 */
export function seedanceUsd(model: string, width: number, height: number, seconds: number, opts: { inputVideoSec?: number } = {}): number {
  const base = SEEDANCE_PER_KTOK[model] ?? 0.014; // unknown model: price as the more expensive tier
  const inSec = Math.max(0, opts.inputVideoSec ?? 0);
  const rate = inSec > 0 ? base * SEEDANCE_VIDEO_REF_FACTOR : base;
  return round4(((width * height * (seconds + inSec) * 24) / 1024 / 1000) * rate);
}

/**
 * MiniMax H3 Max / H3 Max Turbo on fal (docs/H3_ROUTE.md). Billed per REQUESTED second at the requested resolution
 * (standard rates from 2026-11-16, fal llms.txt pages read 2026-11-29:
 * fal.ai/models/minimax/h3-max/image-to-video/llms.txt, .../h3-max/reference-to-video/llms.txt,
 * .../h3-max-turbo/image-to-video/llms.txt). Turbo has no reference-to-video endpoint.
 */
export const H3_MAX_I2V_MODEL = "minimax/h3-max/image-to-video";
export const H3_MAX_R2V_MODEL = "minimax/h3-max/reference-to-video";
export const H3_TURBO_I2V_MODEL = "minimax/h3-max-turbo/image-to-video";
export type H3Resolution = "480P" | "768P" | "1080P";
export const H3_USD_PER_SEC: Record<string, Record<H3Resolution, number>> = {
  [H3_MAX_I2V_MODEL]: { "480P": 0.05, "768P": 0.08, "1080P": 0.16 },
  [H3_MAX_R2V_MODEL]: { "480P": 0.05, "768P": 0.08, "1080P": 0.16 },
  [H3_TURBO_I2V_MODEL]: { "480P": 0.025, "768P": 0.04, "1080P": 0.08 },
};
/**
 * H3 reference tokens (r2v llms.txt, 2026-11-29): 4,096 per request are included; past that $0.02 per 1,000 (prorated).
 * A square reference image = 1,024 tokens; a start / middle / end frame adds the output canvas (w/32 x h/32: ~1,008
 * for 16:9 768p). NOT STATED by fal: non-square reference images (taken as 1,024) and reference videos (taken as one
 * canvas per second: NOT MEASURED, an assumption that errs high) / audio (taken as 0).
 */
export const H3_REF_TOKENS_INCLUDED = 4096;
export const H3_USD_PER_KTOK = 0.02;
export const H3_IMAGE_REF_TOKENS = 1024;
/** H3 output canvas at 768P by aspect (the canvas follows the start image; 1080P is refined from 768P). */
export function h3CanvasTokens(aspect: string): number {
  const d = aspect === "9:16" ? { w: 432, h: 768 } : aspect === "1:1" ? { w: 768, h: 768 } : { w: 1366, h: 768 };
  return Math.floor(d.w / 32) * Math.floor(d.h / 32);
}
/** Reference tokens a reference-to-video request uses (the estimate; the result's reference_tokens is the real count). */
export function h3RefTokens(r: { images: number; startFrame: boolean; videoSec?: number; aspect: string }): number {
  const canvas = h3CanvasTokens(r.aspect);
  return r.images * H3_IMAGE_REF_TOKENS + (r.startFrame ? canvas : 0) + Math.ceil(Math.max(0, r.videoSec ?? 0)) * canvas;
}
/** The billed seconds: fal takes 0.92-15 s and bills the requested duration; we send whole seconds, 1-15. */
export const h3Seconds = (want: number | undefined) => Math.min(15, Math.max(1, Math.round(want ?? 5)));
/** $ of one H3 clip: requested seconds x the rate (+ reference tokens past the included 4,096 on reference-to-video). */
export function h3Usd(model: string, resolution: H3Resolution, seconds: number, refTokens = 0): number {
  const rate = (H3_USD_PER_SEC[model] ?? H3_USD_PER_SEC[H3_MAX_R2V_MODEL]!)[resolution]; // unknown model: the dearer one
  const extra = model === H3_MAX_R2V_MODEL ? (Math.max(0, refTokens - H3_REF_TOKENS_INCLUDED) / 1000) * H3_USD_PER_KTOK : 0;
  return round4(h3Seconds(seconds) * rate + extra);
}

/** gpt-image-2 medium, per generated image, by output size (OpenAI calculator figures). */
export const GPT_IMAGE_USD: Record<string, number> = { "1024x1024": 0.053, "1536x1024": 0.079, "1024x1536": 0.079 };
export const GPT_IMAGE_INPUT_IMAGE_USD = 0.012; // per reference image sent to an edit
/** Token prices used for the actual cost when the API reports usage. */
export const GPT_IMAGE_TOKENS_USD = { textInput: 5 / 1e6, imageInput: 8 / 1e6, output: 30 / 1e6 };

export function gptImageSize(aspect: string): "1024x1024" | "1536x1024" | "1024x1536" {
  return aspect === "9:16" ? "1024x1536" : aspect === "1:1" ? "1024x1024" : "1536x1024";
}

export const round4 = (n: number) => Math.round(n * 10_000) / 10_000;
export const usd = (n: number) => `$${n < 10 ? n.toFixed(2) : n.toFixed(1)}`;

/** The aspect a width x height belongs to (for adapters that only get pixel sizes). */
export function aspectOf(width: number, height: number): "16:9" | "9:16" | "1:1" {
  const r = width / height;
  return r > 1.15 ? "16:9" : r < 0.87 ? "9:16" : "1:1";
}
