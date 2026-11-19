import { loadEnv } from "@frameloop/db";
import { z } from "zod";

loadEnv();

// Validate config once at startup. A bad value fails fast with a clear message.
const EnvSchema = z.object({
  DATABASE_URL: z.string().min(1),
  REDIS_URL: z.string().min(1),
  API_PORT: z.coerce.number().int().positive().default(4000),
  DEV_API_TOKEN: z.string().min(1),
  S3_ENDPOINT: z.string().url(),
  S3_BUCKET: z.string().min(1),
  S3_ACCESS_KEY: z.string().min(1),
  S3_SECRET_KEY: z.string().min(1),
  PROVIDER_MODE: z.enum(["mock", "free"]).default("mock"),
});

export const env = EnvSchema.parse(process.env);
