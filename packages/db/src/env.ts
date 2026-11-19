import { existsSync } from "node:fs";
import { dirname, join } from "node:path";

/**
 * Loads the repo-root .env into process.env.
 * Walks up from the current directory until it finds a .env file,
 * so it works no matter which app or package the process starts in.
 * Values already set in the real environment win (Node's loadEnvFile
 * does not overwrite existing keys).
 */
export function loadEnv(start = process.cwd()): void {
  let dir = start;
  while (true) {
    const file = join(dir, ".env");
    if (existsSync(file)) {
      process.loadEnvFile(file);
      return;
    }
    const parent = dirname(dir);
    if (parent === dir) return; // reached filesystem root, no .env: rely on real env
    dir = parent;
  }
}
