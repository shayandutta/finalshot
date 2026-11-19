import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { findUp, kaggle, kaggleConfigFromEnv } from "@frameloop/providers";
import { loadEnv } from "@frameloop/db";

/**
 * pnpm kaggle:weights: push the two one-time weights notebooks (kaggle/weights: transformer + VAE;
 * kaggle/weights_te: text encoder). Their outputs (the fp16 FastWan copy) are attached to every video run.
 * Uses the Kaggle credentials from .env; prints the status command to follow it.
 */
async function main() {
  loadEnv();
  const cfg = kaggleConfigFromEnv(process.env);
  if (!cfg.username || !cfg.key)
    throw new Error("set KAGGLE_USERNAME and KAGGLE_KEY in .env");
  const dirs: string[] = [];
  try {
    // part 1: transformer + VAE; part 2: text encoder (a notebook's output is capped at ~20 GB)
    for (const [folder, file, slug] of [
      [
        "kaggle/weights",
        "frameloop_weights.ipynb",
        cfg.weightsKernelSlug ?? `${cfg.username}/frameloop-weights`,
      ],
      [
        "kaggle/weights_te",
        "frameloop_weights_te.ipynb",
        cfg.weightsTeKernelSlug ?? `${cfg.username}/frameloop-weights-te`,
      ],
    ] as const) {
      const src = findUp(folder) ?? resolve(process.cwd(), "../..", folder);
      const dir = await mkdtemp(join(tmpdir(), "frameloop-weights-"));
      dirs.push(dir);
      await cp(join(src, file), join(dir, file));
      const meta = JSON.parse(
        await readFile(join(src, "kernel-metadata.json"), "utf8"),
      ) as Record<string, unknown>;
      await writeFile(
        join(dir, "kernel-metadata.json"),
        JSON.stringify({ ...meta, id: slug }, null, 2),
      );
      console.log(await kaggle(cfg, ["kernels", "push", "-p", dir]));
      console.log(`Follow it: .venv-kaggle/bin/kaggle kernels status ${slug}`);
    }
  } finally {
    for (const d of dirs) await rm(d, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error((err as Error).message);
  process.exitCode = 1;
});
