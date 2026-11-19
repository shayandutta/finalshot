import type { NodeType } from "@frameloop/shared";
import { randomInt } from "node:crypto";

/**
 * Which provider/model a new node uses. Mock by default (SPEC §5.5);
 * Milestone 9 switches to fal models when PROVIDER_MODE=real.
 */
export function defaultModel(type: NodeType): { provider: string; modelId: string } {
  if (type === "final_film") return { provider: "ffmpeg", modelId: "ffmpeg:concat" };
  const kind = type === "shot_video" ? "video" : "image";
  return { provider: "mock", modelId: `mock:${kind}` };
}

export function randomSeed(): number {
  return randomInt(0, 2 ** 31 - 1);
}
