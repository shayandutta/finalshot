import type { NodeType } from "@frameloop/shared";
import { randomInt } from "node:crypto";
import { env } from "../env";

/**
 * Which provider/model a NEW node uses. Mock by default (SPEC §5.5). With
 * PROVIDER_MODE=free, images use Cloudflare (9a); video stays mock until 9b.
 * Existing nodes keep their model: it is part of their content hash.
 */
export function defaultModel(type: NodeType): { provider: string; modelId: string } {
  if (type === "final_film") return { provider: "ffmpeg", modelId: "ffmpeg:concat" };
  if (type === "shot_video") return { provider: "mock", modelId: "mock:video" };
  if (env.PROVIDER_MODE === "free") return { provider: "cloudflare", modelId: `cf:${env.CF_IMAGE_MODEL}` };
  return { provider: "mock", modelId: "mock:image" };
}

export function randomSeed(): number {
  return randomInt(0, 2 ** 31 - 1);
}
