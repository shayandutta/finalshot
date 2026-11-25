import type { PrismaClient, Storage, Transfer } from "@frameloop/db";
import type { LlmClient } from "@frameloop/llm";
import type { IdentityScoreProvider, ProviderAdapter, ProviderRegistry } from "@frameloop/providers";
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
  /** R2 transfer storage for Kaggle (optional): early start + clip-by-clip import */
  transfer?: Transfer;
  /** Veo 3.1 Fast on Vertex (PREMIUM_VIDEO=all|hero or PREMIUM_HERO=1, + GEMINI_BACKEND=vertex), else unset; its scope says which clips */
  veo?: ProviderAdapter;
  /** parity P1: Gemini image (KEYFRAME_ENGINE=gemini + GEMINI_BACKEND=vertex) for portraits, plates and keyframes, else unset (klein) */
  gimage?: ProviderAdapter;
  /** WORKFLOWS_PLAN §4g-2: the face-similarity score in the keyframe gate (none until a commercial-OK provider + Shayan's yes) */
  identity?: IdentityScoreProvider;
  /** lip-sync stream: fal Kling lipsync + Sync lipsync-2 (FAL_KEY set), else unset (speaking shots play as voice-over) */
  lipSync?: LipSyncVendors;
}
