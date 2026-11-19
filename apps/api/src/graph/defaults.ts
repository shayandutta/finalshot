import type { NodeType } from "@frameloop/shared";
import { randomInt } from "node:crypto";
import { env } from "../env";

/**
 * Which provider/model a NEW node uses. Mock by default (SPEC §5.5). With
 * PROVIDER_MODE=free, images use Cloudflare (9a) and video uses Kaggle (9b).
 * Existing nodes keep their model: it is part of their content hash.
 */
export function defaultModel(type: NodeType): { provider: string; modelId: string } {
  if (type === "final_film") return { provider: "ffmpeg", modelId: "ffmpeg:concat" };
  if (type === "shot_video") {
    if (env.PROVIDER_MODE === "paid") return { provider: "fal", modelId: `fal:${env.SEEDANCE_DRAFT_MODEL}` }; // draft tier
    return env.PROVIDER_MODE === "free" ? { provider: "kaggle", modelId: "kaggle:wan2.2-ti2v-5b" } : { provider: "mock", modelId: "mock:video" };
  }
  if (env.PROVIDER_MODE === "paid") return { provider: "openai", modelId: `openai:${env.OPENAI_IMAGE_MODEL}` };
  if (env.PROVIDER_MODE === "free") return { provider: "cloudflare", modelId: `cf:${env.CF_IMAGE_MODEL}` };
  return { provider: "mock", modelId: "mock:image" };
}

export function randomSeed(): number {
  return randomInt(0, 2 ** 31 - 1);
}
