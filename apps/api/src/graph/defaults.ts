import { DEFAULT_VIDEO_MODEL, VIDEO_CHOICES, type NodeType } from "@frameloop/shared";
import { MODAL_IMAGE_MODEL_ID } from "@frameloop/providers";
import { randomInt } from "node:crypto";
import { env } from "../env";

/**
 * Which provider/model a NEW node uses. Mock by default (SPEC §5.5). With
 * PROVIDER_MODE=free, images use Cloudflare (9a) and video uses Wan2.2 on Modal (the bake-off
 * pick), with Kaggle as the automatic fallback; the composer's picker can choose per film.
 * Existing nodes keep their model: it is part of their content hash.
 */
export function defaultModel(type: NodeType, videoModelId?: string | null): { provider: string; modelId: string } {
  if (type === "final_film") return { provider: "ffmpeg", modelId: "ffmpeg:concat" };
  if (type === "shot_video") {
    if (env.PROVIDER_MODE === "mock") return { provider: "mock", modelId: "mock:video" };
    const picked = videoModelId && VIDEO_CHOICES.some((c) => c.id === videoModelId) ? videoModelId : null;
    // a Seedance pick needs FAL_KEY (else the film keeps the default model instead of failing at the first clip)
    if (picked && !(picked.startsWith("fal:") && !env.FAL_KEY)) return { provider: picked.split(":")[0]!, modelId: picked };
    if (env.PROVIDER_MODE === "paid") return { provider: "fal", modelId: `fal:${env.SEEDANCE_DRAFT_MODEL}` }; // draft tier
    return env.MODAL_VIDEO_URL ? { provider: "modal", modelId: DEFAULT_VIDEO_MODEL } : { provider: "kaggle", modelId: "kaggle:wan2.2-ti2v-5b" };
  }
  if (env.PROVIDER_MODE === "paid") return { provider: "openai", modelId: `openai:${env.OPENAI_IMAGE_MODEL}` };
  if (env.PROVIDER_MODE === "free") {
    // A3 step 1: same model as Cloudflare on the user's Modal (no daily cap); Cloudflare is the fallback
    if (env.KEYFRAME_PROVIDER === "modal" && env.MODAL_VIDEO_URL) return { provider: "modal", modelId: MODAL_IMAGE_MODEL_ID };
    return { provider: "cloudflare", modelId: `cf:${env.CF_IMAGE_MODEL}` };
  }
  return { provider: "mock", modelId: "mock:image" };
}

export function randomSeed(): number {
  return randomInt(0, 2 ** 31 - 1);
}
