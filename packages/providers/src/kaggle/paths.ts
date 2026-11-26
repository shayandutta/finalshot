import { existsSync } from "node:fs";
import { dirname, join } from "node:path";

/** Walk up from the current folder to find a repo file (the notebook, the CLI venv). */
export function findUp(relative: string, dir = process.cwd()): string | null {
  const candidate = join(dir, relative);
  if (existsSync(candidate)) return candidate;
  const parent = dirname(dir);
  return parent === dir ? null : findUp(relative, parent);
}

/**
 * The CLI in the project venv: `.venv-kaggle/bin/kaggle` (macOS / Linux) or `.venv-kaggle/Scripts/kaggle.exe` (Windows,
 * where a venv puts its programs in Scripts/), else null.
 */
export function venvKaggle(dir = process.cwd(), platform: NodeJS.Platform = process.platform): string | null {
  return platform === "win32" ? findUp(".venv-kaggle/Scripts/kaggle.exe", dir) : findUp(".venv-kaggle/bin/kaggle", dir);
}

/** Config the API and worker share, from env. The CLI defaults to the project venv (.venv-kaggle). */
export function kaggleConfigFromEnv(env: Record<string, string | undefined>) {
  return {
    cliPath: env.KAGGLE_CLI || venvKaggle() || "kaggle",
    username: env.KAGGLE_USERNAME ?? "",
    key: env.KAGGLE_API_TOKEN || env.KAGGLE_KEY || "",
    datasetSlug: env.KAGGLE_DATASET_SLUG ?? "",
    kernelSlug: env.KAGGLE_KERNEL_SLUG ?? "",
    // optional cache of the model weights (kaggle/weights/frameloop_weights.ipynb); default <user>/frameloop-weights
    weightsKernelSlug: env.KAGGLE_WEIGHTS_KERNEL_SLUG || (env.KAGGLE_USERNAME ? `${env.KAGGLE_USERNAME}/frameloop-weights` : undefined),
    weightsTeKernelSlug: env.KAGGLE_WEIGHTS_TE_KERNEL_SLUG || (env.KAGGLE_USERNAME ? `${env.KAGGLE_USERNAME}/frameloop-weights-te` : undefined),
    notebookPath: findUp("kaggle/frameloop_video.ipynb") ?? "kaggle/frameloop_video.ipynb",
  };
}
