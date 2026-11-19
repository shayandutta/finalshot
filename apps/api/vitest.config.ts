import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["src/**/*.test.ts"],
    testTimeout: 20_000,
    // integration tests share one Postgres; run files one at a time
    fileParallelism: false,
  },
});
