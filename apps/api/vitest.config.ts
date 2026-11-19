import { defineConfig } from "vitest/config";
import { dbTestConfig } from "../../packages/db/test/vitest.db";

export default defineConfig({ test: dbTestConfig });
