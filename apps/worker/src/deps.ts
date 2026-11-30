import type { PrismaClient, Storage, Transfer } from "@frameloop/db";
import type { LlmClient } from "@frameloop/llm";
import type { FalLoraFaceRefine, IdentityElementProvider, IdentityScoreProvider, PerformanceTransferProvider, ProviderAdapter, ProviderRegistry, VideoEditProvider } from "@frameloop/providers";
import type { Redis } from "ioredis";
import type { Logger } from "pino";
import type { LipSyncVendors } from "./generation/lipSyncStep";

/** Everything the worker's functions need, passed explicitly (easy to fake in tests). */
export interface Deps {
  prisma: PrismaClient;
  redis: Redis;
  storage: Storage;
  registry: ProviderRegistry;
  llm: LlmClient;
  logger: Logger;
  /** R2 transfer storage (optional): short-lived HTTPS links to keyframes for Cloudflare video */
  transfer?: Transfer;
  /** Veo 3.1 Fast on Vertex (PREMIUM_VIDEO=all|hero or PREMIUM_HERO=1, + GEMINI_BACKEND=vertex), else unset; its scope says which clips */
  veo?: ProviderAdapter;
  /** parity P1: Gemini image (KEYFRAME_ENGINE=gemini + GEMINI_BACKEND=vertex) for portraits, plates and keyframes, else unset (klein) */
  gimage?: ProviderAdapter;
  /** cheap setup (2026-11-29): fal image (FAL_KEY set, FAL_IMAGE_MODEL) for the stills of a film whose clips are on fal H3 / mix */
  falImage?: ProviderAdapter;
  /** WORKFLOWS_PLAN §4g-2: the face-similarity score in the keyframe gate (none until a commercial-OK provider + the owner's yes) */
  identity?: IdentityScoreProvider;
  /** trained face model (FACE_MODEL=1 + FAL_KEY): the LoRA face-refine pass on fal (apps/worker/src/generation/faceModel.ts) */
  faceRefine?: Pick<FalLoraFaceRefine, "refine">;
  /** gap #14: Kling Elements on fal (FAL_KEY set, KLING_ELEMENTS != 0): the shot's Library actors as inline elements on Kling clips */
  identityElement?: IdentityElementProvider;
  /** lip-sync stream: fal Kling lipsync + Sync lipsync-2 (FAL_KEY set), else unset (speaking shots play as voice-over) */
  lipSync?: LipSyncVendors;
  /** gap #19: video-to-video world edit on fal (FAL_KEY + WORLD_EDIT=1: Kling O1 Edit), else unset (world-B shots generated) */
  videoEdit?: VideoEditProvider;
  /** gap #20: performance transfer on fal (FAL_KEY + PERFORMANCE_TRANSFER=1: Kling 3 Motion Control), else unset */
  performance?: PerformanceTransferProvider;
}
