import { loadEnv } from "@frameloop/db";
import { z } from "zod";

loadEnv();

// Validate config once at startup. A bad value fails fast with a clear message.
const EnvSchema = z.object({
  DATABASE_URL: z.string().min(1),
  REDIS_URL: z.string().min(1),
  API_PORT: z.coerce.number().int().positive().default(4000),
  DEV_API_TOKEN: z.string().min(1),
  ADMIN_EMAIL: z.string().default(""),
  ADMIN_PASSWORD: z.string().default(""),
  SESSION_SECRET: z.string().default(""),
  PUBLIC_SITE_URL: z.string().url().default("http://localhost:3000"),
  LIVE_MAX_CONNECTIONS_PER_IP: z.coerce.number().int().min(1).max(50).default(3),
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
  // Part E: the planning model (unset = GEMINI_VISION_MODEL, flash); Idea-mode plans never use flash-lite
  GEMINI_PLANNER_MODEL: z.string().optional(),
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
  // GAPS_1126 #9 / #5: ElevenLabs (AI voice for script-only films, Scribe transcripts of the user's recordings). Unset =
  // no AI voice (the composer says why) and no transcripts (today's behaviour). Hard cap over the ledger's lines, all time.
  ELEVENLABS_API_KEY: z.string().default(""),
  ELEVENLABS_MAX_USD: z.coerce.number().positive().default(5),
  ELEVENLABS_TTS_MODEL: z.string().default(""),
  ELEVENLABS_STT_MODEL: z.string().default(""),
  // stock voices: "female=<id>,<id>;male=<id>" (ElevenLabs retires its default voices 2026-12-31: use library voices)
  ELEVENLABS_VOICES: z.string().default(""),
  // Modal (user's own account): deployed video endpoint + proxy-auth token (modal/frameloop_video.py)
  MODAL_VIDEO_URL: z.string().default(""),
  MODAL_PROXY_KEY: z.string().default(""),
  MODAL_PROXY_SECRET: z.string().default(""),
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
  // where free-mode keyframes/reference images run: "modal" (FLUX.2 klein 4B on an L4, no daily cap,
  // Cloudflare as the fallback) when MODAL_VIDEO_URL is set, else Cloudflare
  KEYFRAME_PROVIDER: z.enum(["modal", "cloudflare"]).default("modal"),
  // read here only to tell the user the real clip length (the worker applies them)
  KAGGLE_MAX_CLIP_SECONDS: z.coerce.number().min(1).max(5).default(3),
  KAGGLE_SMOKE: z.enum(["true", "false"]).default("false").transform((v) => v === "true"),
  KAGGLE_WEEKLY_GPU_MINUTES_BUDGET: z.coerce.number().positive().default(1500),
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
