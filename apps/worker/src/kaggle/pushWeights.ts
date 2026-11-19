import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { findUp, kaggle, kaggleConfigFromEnv } from "@frameloop/providers";
import { loadEnv } from "@frameloop/db";

/**
 * pnpm kaggle:weights: push the one-time weights notebook (kaggle/weights) as a new version of
 * <user>/frameloop-weights. Its output (the fp16 FastWan copy) is attached to every video run.
 * Uses the Kaggle credentials from .env; prints the status command to follow it.
 */
async function main() {
  loadEnv();
  const cfg = kaggleConfigFromEnv(process.env);
  if (!cfg.username || !cfg.key) throw new Error("set KAGGLE_USERNAME and KAGGLE_KEY in .env");
  const src = findUp("kaggle/weights") ?? resolve(process.cwd(), "../../kaggle/weights");
  const dir = await mkdtemp(join(tmpdir(), "frameloop-weights-"));
  try {
    await cp(join(src, "frameloop_weights.ipynb"), join(dir, "frameloop_weights.ipynb"));
    const meta = JSON.parse(await readFile(join(src, "kernel-metadata.json"), "utf8")) as Record<string, unknown>;
    const slug = cfg.weightsKernelSlug ?? `${cfg.username}/frameloop-weights`;
    await writeFile(join(dir, "kernel-metadata.json"), JSON.stringify({ ...meta, id: slug }, null, 2));
    console.log(await kaggle(cfg, ["kernels", "push", "-p", dir]));
    console.log(`Follow it: .venv-kaggle/bin/kaggle kernels status ${slug}`);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error((err as Error).message);
  process.exitCode = 1;
});
