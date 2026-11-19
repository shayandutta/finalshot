import { loadEnv } from "@frameloop/db";
import { z } from "zod";

loadEnv();

const EnvSchema = z.object({
  DATABASE_URL: z.string().min(1),
  REDIS_URL: z.string().min(1),
  PROVIDER_MODE: z.enum(["mock", "real"]).default("mock"),
});

export const env = EnvSchema.parse(process.env);
