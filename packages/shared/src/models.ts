import { FAL_IMAGE_MODELS } from "./falImage";

/**
 * Model registry, minimal version (QUICKSTART_MASTERPLAN §5.2; Q3 Settings reads it).
 * Speed/quality/cost hints and the licence. `defaultable: false` = never picked automatically.
 */
export interface ImageModelInfo {
  id: string; // adapter id
  provider: "cloudflare" | "openai" | "modal" | "fal" | "mock";
  label: string;
  quality: "basic" | "good" | "high";
  speed: "fast" | "medium" | "slow";
  costNote: string;
  licence: { name: string; commercial: boolean; note?: string };
  defaultable: boolean;
}

export const IMAGE_MODELS: ImageModelInfo[] = [
  {
    id: "cf:@cf/black-forest-labs/flux-2-klein-4b", provider: "cloudflare", label: "FLUX.2 klein 4B", quality: "basic", speed: "fast",
    costNote: "~115 neurons per 1024px keyframe (~85/day on the free 10k)",
    licence: { name: "Apache-2.0 (open weights)", commercial: true }, defaultable: true,
  },
  {
    id: "modal:flux2-klein-4b", provider: "modal", label: "FLUX.2 klein 4B (Modal L4)", quality: "basic", speed: "fast",
    costNote: "~$0.002 per keyframe on your Modal credit; same model and settings as Cloudflare, no daily cap",
    licence: { name: "Apache-2.0 (open weights)", commercial: true }, defaultable: true,
  },
  {
    id: "cf:@cf/black-forest-labs/flux-2-klein-9b", provider: "cloudflare", label: "FLUX.2 klein 9B", quality: "good", speed: "medium",
    costNote: "~1,400 neurons per keyframe (~7/day on the free 10k)",
    licence: { name: "non-commercial licence", commercial: false, note: "BFL non-commercial licence for the open weights; check Cloudflare's and BFL's terms before offering it to paying users. Local/dev only." },
    defaultable: false,
  },
  {
    id: "cf:@cf/black-forest-labs/flux-2-dev", provider: "cloudflare", label: "FLUX.2 dev", quality: "high", speed: "slow",
    costNote: "billed per step: ~25 steps x ~190 neurons per keyframe (a few per day on the free 10k)",
    licence: { name: "non-commercial licence", commercial: false, note: "FLUX.2 [dev] open weights are non-commercial; check Cloudflare's and BFL's terms. Local/dev only." },
    defaultable: false,
  },
  {
    id: "openai:gpt-image-2", provider: "openai", label: "gpt-image-2", quality: "high", speed: "medium",
    costNote: "~$0.05-0.08 per image (medium)", licence: { name: "OpenAI terms", commercial: true }, defaultable: true,
  },
  // cheap setup (2026-11-29, falImage.ts): portraits, plates and keyframes when the film's clips are on fal (H3 or the
  // "best value" mix) and FAL_KEY is set; FAL_IMAGE_MODEL picks one (default Seedream 5 Lite). Quality NOT MEASURED.
  ...Object.values(FAL_IMAGE_MODELS).map((m): ImageModelInfo => ({
    id: `falimg:${m.key}`, provider: "fal", label: m.label, quality: "high", speed: "medium",
    costNote: `$${m.usdPerImage} per image (${m.source})`, licence: { name: "fal + model vendor terms", commercial: true }, defaultable: false,
  })),
];

export const imageModel = (id: string) => IMAGE_MODELS.find((m) => m.id === id);

export interface VideoModelInfo {
  id: string;
  provider: "modal" | "cloudflare" | "fal" | "local" | "study";
  label: string;
  usdPerSec: number | null; // null = your own credit/quota (Modal: H100 seconds)
  licence: { name: string; commercial: boolean | null; note?: string };
  defaultable: boolean;
  /** false = study / bake-off only (vendor-study/): never registered, picked, defaulted or shipped */
  shippable?: boolean;
}

/** Video models (Q8). Default: Wan2.2 on Modal (picked from the bake-off); unconfirmed licences never default. */
export const VIDEO_MODELS: VideoModelInfo[] = [
  { id: "still:ffmpeg", provider: "local", label: "Living still (ambient shots)", usdPerSec: 0, licence: { name: "ours", commercial: true }, defaultable: true },
  // usdPerSec measured in the bake-off (2026-11-20, 720p on an H100): Wan ~$0.14 and LTX-2 ~$0.07 per 5 s clip
  { id: "modal:wan22", provider: "modal", label: "Wan2.2-I2V-A14B + Lightning 4-step (Modal H100)", usdPerSec: 0.028, licence: { name: "Apache-2.0", commercial: true }, defaultable: true },
  { id: "modal:ltx2", provider: "modal", label: "LTX-2 distilled, with audio (Modal H100)", usdPerSec: 0.014, licence: { name: "LTX-2 Community License (weights); code Apache-2.0", commercial: null, note: "commercial terms unconfirmed: never a default until the licence is checked" }, defaultable: false },
  { id: "cfv:lightricks/ltx-2-5-fast", provider: "cloudflare", label: "LTX-2.5 fast, 720p, audio (Cloudflare)", usdPerSec: 0.09, licence: { name: "Cloudflare third-party model terms", commercial: true }, defaultable: false },
  // Seedance 2.0 on fal (needs FAL_KEY; every clip counts against FAL_MAX_USD). Rates: fal llms.txt / pricing, 2026-11-26.
  { id: "fal:mix", provider: "fal", label: "Best value: hero / hit shots on Seedance 2.0 720p, the rest on Kling 3 Pro (audio off, our mix)", usdPerSec: 0.15, licence: { name: "fal + ByteDance / Kuaishou model terms", commercial: true }, defaultable: false },
  { id: "fal:fal-ai/kling-video/v3/pro/image-to-video", provider: "fal", label: "Kling 3 Pro, audio off (fal)", usdPerSec: 0.112, licence: { name: "fal + Kuaishou model terms", commercial: true }, defaultable: false },
  { id: "fal:fal-ai/kling-video/v2.6/pro/image-to-video", provider: "fal", label: "Kling 2.6 Pro, audio off, 5 / 10 s (fal)", usdPerSec: 0.07, licence: { name: "fal + Kuaishou model terms", commercial: true }, defaultable: false },
  { id: "fal:bytedance/seedance-2.0/mini/image-to-video", provider: "fal", label: "Seedance 2.0 Mini, 720p (fal)", usdPerSec: 0.1512, licence: { name: "fal + ByteDance model terms", commercial: true }, defaultable: false },
  { id: "fal:bytedance/seedance-2.0/image-to-video", provider: "fal", label: "Seedance 2.0, 720p, audio (fal)", usdPerSec: 0.3024, licence: { name: "fal + ByteDance model terms", commercial: true }, defaultable: false },
  { id: "fal:bytedance/seedance-2.0/reference-to-video", provider: "fal", label: "Seedance 2.0 references (faces, products, place), 720p, audio (fal)", usdPerSec: 0.3024, licence: { name: "fal + ByteDance model terms", commercial: true }, defaultable: false },
  { id: "fal:bytedance/seedance-2.0/fast/image-to-video", provider: "fal", label: "Seedance 2.0 Fast, 480p draft, audio (fal)", usdPerSec: 0.1076, licence: { name: "fal + ByteDance model terms", commercial: true }, defaultable: false },
  // MiniMax H3 on fal (Shayan 2026-11-29; docs/H3_ROUTE.md). Rates: H3_USD_PER_SEC (pricing.ts; fal llms.txt, 2026-11-29),
  // 768P. "fal:h3" = per shot: the user's references -> Max reference-to-video, else Turbo image-to-video.
  { id: "fal:h3", provider: "fal", label: "Cheap: MiniMax H3 (shots with your photos on H3 Max references, the rest on H3 Max Turbo), 768p, audio", usdPerSec: 0.04, licence: { name: "fal + MiniMax model terms (NOT CHECKED)", commercial: null, note: "fal / MiniMax API terms not read yet" }, defaultable: false },
  { id: "fal:minimax/h3-max-turbo/image-to-video", provider: "fal", label: "MiniMax H3 Max Turbo, 768p, audio (fal)", usdPerSec: 0.04, licence: { name: "fal + MiniMax model terms (NOT CHECKED)", commercial: null }, defaultable: false },
  { id: "fal:minimax/h3-max/image-to-video", provider: "fal", label: "MiniMax H3 Max, 768p, audio (fal)", usdPerSec: 0.08, licence: { name: "fal + MiniMax model terms (NOT CHECKED)", commercial: null }, defaultable: false },
  { id: "fal:minimax/h3-max/reference-to-video", provider: "fal", label: "MiniMax H3 Max references (faces, products, place), 768p, audio (fal)", usdPerSec: 0.08, licence: { name: "fal + MiniMax model terms (NOT CHECKED)", commercial: null }, defaultable: false },
  { id: "cfv:bytedance/seedance-2.0", provider: "cloudflare", label: "Seedance 2.0, 480p, audio (Cloudflare)", usdPerSec: 0.07, licence: { name: "Cloudflare third-party model terms", commercial: true }, defaultable: false },
  // study only (vendor-study/, docs/VIMAX_PORT.md): bake-off experiments, NOT SHIPPABLE
  { id: "study:holocine", provider: "study", label: "HoloCine multi-shot (study only)", usdPerSec: null, licence: { name: "CC BY-NC-SA 4.0", commercial: false, note: "non-commercial: study and bake-offs only, never in apps/ or packages/" }, defaultable: false, shippable: false },
];

/**
 * Third-party projects we study but never ship (vendor-study/, gitignored). Nothing in apps/ or
 * packages/ may import, call or copy them. ViMax (MIT) is the exception: its prompts/agents are
 * ported into the TypeScript planner with credit in THIRD_PARTY_NOTICES.md.
 */
export const NOT_SHIPPABLE = [
  { name: "OpenMontage", licence: "AGPL-3.0", use: "internal study only" },
  { name: "HoloCine", licence: "CC BY-NC-SA 4.0 (non-commercial)", use: "internal study and bake-off experiments only" },
] as const;

/** R7: the clip length a video model is trained on (Wan 2.2 A14B: 81 frames at 16 fps = 5 s). */
export const NATIVE_CLIP_SEC: Record<string, number> = { "modal:wan22": 5 };
export const nativeClipSec = (modelId: string | null | undefined): number | undefined => (modelId ? NATIVE_CLIP_SEC[modelId] : undefined);

export const isShippableVideoModel = (id: string) => VIDEO_MODELS.find((m) => m.id === id)?.shippable !== false;

/** The video model picker in the composer: what the user can choose per film. */
export const VIDEO_CHOICES = [
  { id: "modal:wan22", label: "Wan2.2", note: "Best quality · 720p · ~$0.14 per 5s clip" },
  { id: "modal:ltx2", label: "LTX-2", note: "Faster, with audio · ~$0.07 per 5s clip · licence not yet checked for commercial use" },
  { id: "fal:mix", label: "Best value (Kling + Seedance)", note: "Hero, hit and impossible-moment shots on Seedance (with your motion video: Seedance + references), the rest on Kling 3 · 720p · ~$5 per 20s film (fal)" },
  { id: "fal:h3", label: "Cheapest (MiniMax H3)", note: "Shots with your photos, actors or products on H3 Max + references (~$0.40 per 5s clip), the rest on H3 Max Turbo (~$0.20 per 5s clip) · 768p, audio · quality not yet tested (fal)" },
  { id: "fal:fal-ai/kling-video/v3/pro/image-to-video", label: "Kling 3", note: "Good motion and faces · 720p · ~$0.56 per 5s clip (fal)" },
  { id: "fal:bytedance/seedance-2.0/image-to-video", label: "Seedance 2.0", note: "Big motion, native audio · 720p · ~$1.50 per 5s clip (fal)" },
  { id: "fal:bytedance/seedance-2.0/reference-to-video", label: "Seedance 2.0 + references", note: "Faces, products and place sent as references · 720p · ~$1.50 per 5s clip (fal)" },
] as const;
export type VideoChoice = (typeof VIDEO_CHOICES)[number]["id"];
export const DEFAULT_VIDEO_MODEL: VideoChoice = "modal:wan22";

/**
 * Video models that were removed (Kaggle, Shayan 2026-11-26: "no usecase"). An older project, session or shot node
 * that still names one is moved to the default model, and the swap is shown or recorded (never silent).
 */
export const RETIRED_VIDEO_MODELS: readonly { prefix: string; reason: string }[] = [{ prefix: "kaggle:", reason: "Kaggle was removed (2026-11-26)" }];
/** Why a model id is retired (the swap's reason), or null when it is not. Pure. */
export function retiredVideoModel(id: string | null | undefined): string | null {
  return (id && RETIRED_VIDEO_MODELS.find((r) => id.startsWith(r.prefix))?.reason) || null;
}

/** The env a video choice's availability depends on (the API passes its own; the worker registers the same way). */
export interface VideoModelEnv {
  PROVIDER_MODE?: string;
  FAL_KEY?: string;
  MODAL_VIDEO_URL?: string;
  MODAL_PROXY_KEY?: string;
  MODAL_PROXY_SECRET?: string;
}

/**
 * Gap 3 (docs/GAPS_1126_PLAN.md): why a composer choice cannot run in this environment, or null when it can. Mirrors
 * ProviderRegistry: fal models need FAL_KEY (any real mode), Modal needs its URL + proxy key + secret. A retired model
 * (Kaggle) is never available: the film moves to the default, said. Mock mode makes every clip a mock clip, so every
 * offered choice is "available" there. Pure.
 */
export function videoChoiceUnavailable(id: string, env: VideoModelEnv): string | null {
  const retired = retiredVideoModel(id);
  if (retired) return retired;
  if (!VIDEO_CHOICES.some((c) => c.id === id)) return "not a video model the composer offers";
  if (env.PROVIDER_MODE === "mock") return null;
  if (id.startsWith("fal:")) return env.FAL_KEY ? null : "needs FAL_KEY";
  if (id.startsWith("modal:")) return env.MODAL_VIDEO_URL && env.MODAL_PROXY_KEY && env.MODAL_PROXY_SECRET ? null : "needs MODAL_VIDEO_URL";
  return null;
}

/** One composer choice with its availability here (GET /quickstart/video-models). */
export interface VideoChoiceStatus { id: VideoChoice; label: string; note: string; available: boolean; reason?: string }

export function videoChoicesFor(env: VideoModelEnv): VideoChoiceStatus[] {
  return VIDEO_CHOICES.map((c) => {
    const reason = videoChoiceUnavailable(c.id, env);
    return { id: c.id, label: c.label, note: c.note, available: !reason, ...(reason ? { reason } : {}) };
  });
}
