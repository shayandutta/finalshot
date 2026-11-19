/**
 * USD pricing for paid providers (from fal / OpenAI docs, 2026-11).
 * fal Seedance bills tokens = width x height x seconds x 24 / 1024; audio is free.
 * OpenAI gpt-image-2: per-image estimates for medium quality; actual cost comes
 * from the usage the API returns. Re-check these when providers change prices.
 */
export const SEEDANCE_PER_KTOK: Record<string, number> = {
  "bytedance/seedance-2.0/fast/image-to-video": 0.0112, // 720p = $0.2419/s
  "bytedance/seedance-2.0/fast/text-to-video": 0.0112,
  "bytedance/seedance-2.0/image-to-video": 0.014, // 720p = $0.3034/s
  "bytedance/seedance-2.0/text-to-video": 0.014,
};

/** Output pixels Seedance renders for a resolution + aspect ratio. */
export function seedanceDims(resolution: "480p" | "720p", aspect: string): { width: number; height: number } {
  const short = resolution === "480p" ? 480 : 720;
  const long = resolution === "480p" ? 854 : 1280;
  if (aspect === "9:16") return { width: short, height: long };
  if (aspect === "1:1") return { width: short, height: short };
  return { width: long, height: short };
}

export function seedanceUsd(model: string, width: number, height: number, seconds: number): number {
  const rate = SEEDANCE_PER_KTOK[model] ?? 0.014; // unknown model: price as the more expensive tier
  return round4(((width * height * seconds * 24) / 1024 / 1000) * rate);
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
