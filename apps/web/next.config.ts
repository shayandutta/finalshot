import type { NextConfig } from "next";
import { existsSync } from "node:fs";
import { resolve } from "node:path";

// Next only reads .env files from apps/web; the repo keeps one .env at the root.
const rootEnv = resolve(process.cwd(), "../../.env");
if (existsSync(rootEnv)) process.loadEnvFile(rootEnv);

const config: NextConfig = {
  // separate build folder for test/production builds, so they never clash with `next dev` (.next)
  distDir: process.env.NEXT_DIST_DIR || ".next",
  transpilePackages: ["@frameloop/shared"],
  // keep the dev badge away from bottom-left UI (VISUAL_PASS §3.1)
  devIndicators: { position: "bottom-right" },
  env: {
    NEXT_PUBLIC_API_URL: process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:4000",
    // single dev user (SPEC §2). Visible in the browser bundle: dev only.
    NEXT_PUBLIC_DEV_API_TOKEN: process.env.DEV_API_TOKEN ?? "dev-token",
  },
};

export default config;
