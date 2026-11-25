import { loadEnv } from "@frameloop/db";
import { z } from "zod";

loadEnv();

const EnvSchema = z.object({
  DATABASE_URL: z.string().min(1),
  REDIS_URL: z.string().min(1),
  S3_ENDPOINT: z.string().url(),
  S3_BUCKET: z.string().min(1),
  S3_ACCESS_KEY: z.string().min(1),
  S3_SECRET_KEY: z.string().min(1),
  LLM_PROVIDER: z.enum(["gemini", "fixture"]).default("fixture"),
  GEMINI_API_KEY: z.string().default(""),
  GEMINI_TEXT_MODEL: z.string().default(""),
  GEMINI_VISION_MODEL: z.string().default(""), // the judge (gemini-3.5-flash)
  // judge's daily quota used up: "fallback" = judge with GEMINI_JUDGE_FALLBACK_MODEL (weaker) until reset; "wait" = park the shot (Settings in Q3)
  JUDGE_ON_QUOTA: z.enum(["fallback", "wait"]).default("fallback"),
  GEMINI_JUDGE_FALLBACK_MODEL: z.string().default("gemini-3.5-flash-lite"),
  MAX_LLM_SPEND_USD: z.coerce.number().positive().default(2),
  PROVIDER_MODE: z.enum(["mock", "free", "paid"]).default("paid"), // tests force mock
  FAL_KEY: z.string().default(""),
  OPENAI_API_KEY: z.string().default(""),
  OPENAI_IMAGE_MODEL: z.string().default("gpt-image-2"),
  OPENAI_IMAGE_QUALITY: z.enum(["low", "medium", "high"]).default("medium"),
  SEEDANCE_DRAFT_MODEL: z.string().default("bytedance/seedance-2.0/fast/image-to-video"),
  SEEDANCE_FINAL_MODEL: z.string().default("bytedance/seedance-2.0/image-to-video"),
  // hard cap on fal (Seedance) spend, all time, from the ledger's "fal" lines; new fal clips wait once it is reached
  FAL_MAX_USD: z.coerce.number().positive().default(10),
  // Modal (user's own account): deployed video endpoint + proxy-auth token (modal/frameloop_video.py)
  MODAL_VIDEO_URL: z.string().default(""),
  MODAL_PROXY_KEY: z.string().default(""),
  MODAL_PROXY_SECRET: z.string().default(""),
  // 4b camera control (modal/frameloop_wancam.py): its endpoint; used only with WAN_CAM_ENABLED=1 (read from process.env)
  MODAL_WANCAM_URL: z.string().default(""),
  WANCAM_SIZE: z.enum(["480p", "720p"]).default("480p"), // 720p on one H100: memory and time NOT MEASURED
  // R2: temporary transfer storage for Kaggle (private bucket, presigned URLs, objects deleted after 1 day)
  R2_ACCOUNT_ID: z.string().default(""),
  R2_ACCESS_KEY_ID: z.string().default(""),
  R2_SECRET_ACCESS_KEY: z.string().default(""),
  R2_BUCKET: z.string().default("frameloop-transfer"),
  FAL_WEBHOOK_URL: z.string().default(""), // off by default: laptops have no public URL, so we poll
  FILM_BUDGET_USD: z.coerce.number().positive().default(12),
  DAILY_SPEND_USD: z.coerce.number().positive().default(25),

  CF_ACCOUNT_ID: z.string().default(""),
  CF_API_TOKEN: z.string().default(""),
  CF_IMAGE_MODEL: z.string().default("@cf/black-forest-labs/flux-2-klein-4b"),
  CF_DAILY_NEURON_BUDGET: z.coerce.number().positive().default(9000),
  KAGGLE_MAX_SHOTS_PER_RUN: z.coerce.number().int().min(1).max(20).default(8),
  KAGGLE_WEEKLY_GPU_MINUTES_BUDGET: z.coerce.number().positive().default(1500),
  KAGGLE_MAX_CLIP_SECONDS: z.coerce.number().min(1).max(5).default(3),
  KAGGLE_POLL_SECONDS: z.coerce.number().int().min(5).default(20),
  KAGGLE_SMOKE: z.enum(["true", "false"]).default("false").transform((v) => v === "true"),
});


/** PROVIDER_MODE=paid needs both keys: fail at startup, not mid-run (PAID_MODELS.md). */
function requirePaidKeys<T extends { PROVIDER_MODE: string; FAL_KEY: string; OPENAI_API_KEY: string }>(e: T): T {
  if (e.PROVIDER_MODE !== "paid") return e;
  for (const k of ["FAL_KEY", "OPENAI_API_KEY"] as const) {
    if (!e[k]) throw new Error(`set ${k} in .env (PROVIDER_MODE=paid), or set PROVIDER_MODE=mock for local tests`);
  }
  return e;
}

export const env = requirePaidKeys(EnvSchema.parse(process.env));
