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
