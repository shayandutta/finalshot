import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { TEST_DATABASE_URL } from "./vitest.db";

/** Runs once before the tests: create/migrate the test database. */
export default function setup() {
  const root = resolve(process.cwd(), "../..");
  execFileSync("pnpm", ["exec", "prisma", "migrate", "deploy", "--schema", "packages/db/prisma/schema.prisma"], {
    cwd: root,
    env: { ...process.env, DATABASE_URL: TEST_DATABASE_URL },
    stdio: "ignore",
    shell: process.platform === "win32", // Windows: pnpm is pnpm.cmd, found only through a shell (no change elsewhere)
  });
}
