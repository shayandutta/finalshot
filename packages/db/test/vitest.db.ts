import { existsSync } from "node:fs";
import { resolve } from "node:path";

/**
 * Shared vitest settings for tests that touch Postgres. They run against a
 * separate database, `frameloop_test_main` (the beta worktree uses `frameloop_test`), so tests never touch dev data
 * (e.g. the relay test would otherwise claim real outbox rows).
 * Every package lives two levels below the repo root.
 */
const root = resolve(process.cwd(), "../..");
const envFile = resolve(root, ".env");
if (!process.env.DATABASE_URL && existsSync(envFile)) process.loadEnvFile(envFile);

export const TEST_DATABASE_URL = (process.env.DATABASE_URL ?? "").replace(/\/([^/?]+)(\?.*)?$/, "/frameloop_test_main$2");

export const dbTestConfig = {
  include: ["src/**/*.test.ts"],
  testTimeout: 30_000,
  hookTimeout: 30_000,
  fileParallelism: false,
  env: { DATABASE_URL: TEST_DATABASE_URL, PROVIDER_MODE: "mock", LLM_PROVIDER: "fixture" },
  globalSetup: [resolve(root, "packages/db/test/globalSetup.ts")],
};
