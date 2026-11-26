import { existsSync } from "node:fs";
import { dirname, join } from "node:path";

/** Walk up from the current folder to find a repo file (fixtures, evals, the golden gallery). */
export function findUp(relative: string, dir = process.cwd()): string | null {
  const candidate = join(dir, relative);
  if (existsSync(candidate)) return candidate;
  const parent = dirname(dir);
  return parent === dir ? null : findUp(relative, parent);
}
