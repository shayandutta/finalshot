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
  GEMINI_VISION_MODEL: z.string().default(""),
  MAX_LLM_SPEND_USD: z.coerce.number().positive().default(2),
  PROVIDER_MODE: z.enum(["mock", "free"]).default("mock"),
  CF_ACCOUNT_ID: z.string().default(""),
  CF_API_TOKEN: z.string().default(""),
  CF_IMAGE_MODEL: z.string().default("@cf/black-forest-labs/flux-2-klein-4b"),
  CF_DAILY_NEURON_BUDGET: z.coerce.number().positive().default(9000),
});

export const env = EnvSchema.parse(process.env);
