import { videoChoicesFor, type NodeType } from "@frameloop/shared";
import { MODAL_IMAGE_MODEL_ID } from "@frameloop/providers";
import { randomInt } from "node:crypto";
import { env } from "../env";
import { pickVideoModel, refusePick, type VideoEnv } from "./videoModel";

/**
 * Which provider/model a NEW node uses. Mock by default (SPEC §5.5). With
 * PROVIDER_MODE=free, images use Cloudflare (9a) and video uses Wan2.2 on Modal (the bake-off
 * pick), else living stills (Kaggle removed 2026-11-26); the composer's picker can choose per film.
 * Existing nodes keep their model: it is part of their content hash.
 */
export function defaultModel(type: NodeType, videoModelId?: string | null): { provider: string; modelId: string } {
  if (type === "final_film") return { provider: "ffmpeg", modelId: "ffmpeg:concat" };
  if (type === "shot_video") {
    // gap 3: a film never silently swaps the user's pick for another model; a pick that cannot run here is refused
    refuseUnavailablePick(videoModelId);
    const { provider, modelId } = videoModelFor(videoModelId);
    return { provider, modelId };
  }
  if (env.PROVIDER_MODE === "paid") return { provider: "openai", modelId: `openai:${env.OPENAI_IMAGE_MODEL}` };
  if (env.PROVIDER_MODE === "free") {
    // A3 step 1: same model as Cloudflare on the user's Modal (no daily cap); Cloudflare is the fallback
    if (env.KEYFRAME_PROVIDER === "modal" && env.MODAL_VIDEO_URL) return { provider: "modal", modelId: MODAL_IMAGE_MODEL_ID };
    return { provider: "cloudflare", modelId: `cf:${env.CF_IMAGE_MODEL}` };
  }
  return { provider: "mock", modelId: "mock:image" };
}

/** The env the video choices depend on (gap 3), from the API's validated env. */
export function apiVideoEnv(): VideoEnv {
  return { PROVIDER_MODE: env.PROVIDER_MODE, FAL_KEY: env.FAL_KEY, MODAL_VIDEO_URL: env.MODAL_VIDEO_URL, MODAL_PROXY_KEY: env.MODAL_PROXY_KEY, MODAL_PROXY_SECRET: env.MODAL_PROXY_SECRET, SEEDANCE_DRAFT_MODEL: env.SEEDANCE_DRAFT_MODEL };
}

/** GET /quickstart/video-models: every composer choice with whether it can run here (and why not). */
export function videoModelChoices() {
  return { choices: videoChoicesFor(apiVideoEnv()) };
}

/** The shot-video model for a project's pick in this API's env, without throwing (see videoModel.ts). */
export function videoModelFor(videoModelId?: string | null) {
  return pickVideoModel(videoModelId, apiVideoEnv());
}

/** Session create: refuse (422, with the reason) a pick that cannot run here. */
export function refuseUnavailablePick(videoModelId?: string | null): void {
  refusePick(videoModelId, apiVideoEnv());
}

export function randomSeed(): number {
  return randomInt(0, 2 ** 31 - 1);
}
