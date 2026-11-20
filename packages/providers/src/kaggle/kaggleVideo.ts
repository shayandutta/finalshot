import { estimateCredits } from "@frameloop/shared";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { PermanentError, type GenInput, type ProviderAdapter } from "../types";
import { kaggle, parseKernelStatus, type KaggleAuth, type RunState } from "./cli";

export const KAGGLE_MODEL_ID = "kaggle:wan2.2-ti2v-5b";

export interface KaggleConfig extends KaggleAuth {
  datasetSlug: string; // user/frameloop-inputs (private)
  kernelSlug: string; // user/frameloop-video
  notebookPath: string; // kaggle/frameloop_video.ipynb
  weightsKernelSlug?: string; // user/frameloop-weights: cached fp16 transformer + VAE, attached when its run is complete
  weightsTeKernelSlug?: string; // user/frameloop-weights-te: cached fp16 text encoder
}

/** One shot in manifest.json, exactly what the notebook reads. */
export interface ManifestShot {
  shotId: string;
  keyframe: string;
  prompt: string;
  seed: number;
  width: number;
  height: number;
  numFrames: number; // 4k + 1
  fps: number;
  keyframeUrl?: string; // R2: presigned GET; the notebook waits for the keyframe to appear (early start)
  clipPutUrl?: string; // R2: presigned PUT; the notebook uploads the clip the moment it is done
  previewPutUrl?: string; // R2: presigned PUT for the fast TAEHV preview (never used in the final film)
}

export const ResultsSchema = z.object({
  runId: z.string(),
  shots: z.array(z.object({ shotId: z.string(), ok: z.boolean(), error: z.string().optional(), seconds: z.number().optional() })),
});
export type RunResults = z.infer<typeof ResultsSchema>;

/** Wan wants 4k+1 frames. */
export const framesFor = (seconds: number, fps: number) => Math.max(1, Math.round((seconds * fps - 1) / 4)) * 4 + 1;

/**
 * Video on a free Kaggle GPU (SPEC_ADDENDUM A5). Kaggle runs are batches
 * (loading the model is slow), so per-job submit() is not used: the worker's
 * Kaggle batcher drives startRun / runStatus / fetchResults. The adapter is
 * still registered for cost estimates and model lookup.
 */
export class KaggleVideoAdapter implements ProviderAdapter {
  readonly id = KAGGLE_MODEL_ID;
  readonly capabilities = { kind: "video" as const, imageRefs: 1, maxDurationSec: 5, audio: false, batch: true };

  constructor(readonly config: KaggleConfig) {}

  estimateCost(input: GenInput): number {
    return estimateCredits(input.nodeType, input.params);
  }

  async submit(): Promise<{ providerJobId: string }> {
    throw new PermanentError("Kaggle video jobs run in batches through the worker's Kaggle batcher");
  }

  async getStatus() {
    return { state: "running" as const };
  }

  /** Upload inputs as a new dataset version, wait until Kaggle has processed it, push + run the notebook. */
  async startRun(runId: string, dir: string, shots: (ManifestShot & { image?: Buffer })[], steps: number): Promise<void> {
    const c = this.config;
    const input = join(dir, "input");
    const kernel = join(dir, "kernel");
    await mkdir(input, { recursive: true });
    await mkdir(kernel, { recursive: true });

    for (const s of shots) if (s.image) await writeFile(join(input, s.keyframe), s.image); // early start: later keyframes come through R2
    const manifest = { runId, steps, shots: shots.map(({ image: _img, ...rest }) => rest) };
    await writeFile(join(input, "manifest.json"), JSON.stringify(manifest, null, 2));
    await writeFile(join(input, "dataset-metadata.json"), JSON.stringify({ id: c.datasetSlug, title: c.datasetSlug.split("/")[1], licenses: [{ name: "CC0-1.0" }] }));
    await kaggle(c, ["datasets", "version", "-p", input, "-m", `frameloop ${runId}`, "--dir-mode", "skip", "-q"]);
    await this.waitForDataset();

    await writeFile(join(kernel, "frameloop_video.ipynb"), await readFile(c.notebookPath));
    // both cache parts (transformer + VAE; text encoder) when their notebooks finished: no download per run
    const weights = (await Promise.all([this.config.weightsKernelSlug, this.config.weightsTeKernelSlug].map((s) => this.cachedWeights(s)))).filter((s): s is string => !!s);
    await writeFile(join(kernel, "kernel-metadata.json"), JSON.stringify({
      id: c.kernelSlug,
      title: c.kernelSlug.split("/")[1],
      code_file: "frameloop_video.ipynb",
      language: "python",
      kernel_type: "notebook",
      is_private: true,
      enable_gpu: true,
      enable_internet: true, // to download the model weights
      dataset_sources: [c.datasetSlug],
      competition_sources: [],
      kernel_sources: weights, // cached fp16 FastWan (2 notebooks: a notebook's output is capped at ~20 GB)
    }, null, 2));
    await kaggle(c, ["kernels", "push", "-p", kernel, "--accelerator", "NvidiaTeslaT4"]);
  }

  /** The weights notebook's slug if it has finished successfully (its output is the cache), else null. */
  private async cachedWeights(slug: string | undefined): Promise<string | null> {
    if (!slug) return null;
    try {
      return parseKernelStatus(await kaggle(this.config, ["kernels", "status", slug], 60_000)) === "complete" ? slug : null;
    } catch {
      return null; // not created yet: download from Hugging Face instead
    }
  }

  private async waitForDataset(maxMs = 10 * 60_000): Promise<void> {
    const start = Date.now();
    while (Date.now() - start < maxMs) {
      const out = (await kaggle(this.config, ["datasets", "status", this.config.datasetSlug])).toLowerCase();
      if (out.includes("ready")) return;
      if (out.includes("error")) throw new Error(`dataset version failed: ${out.trim()}`);
      await new Promise((r) => setTimeout(r, 5_000));
    }
    throw new Error("dataset version still processing after 10 minutes");
  }

  async runStatus(): Promise<RunState> {
    return parseKernelStatus(await kaggle(this.config, ["kernels", "status", this.config.kernelSlug]));
  }

  /** Download /kaggle/working into dir/output. Returns validated results (null if missing) + the log tail. */
  async fetchResults(dir: string): Promise<{ results: RunResults | null; outputDir: string; logTail: string }> {
    const outputDir = join(dir, "output");
    await mkdir(outputDir, { recursive: true });
    await kaggle(this.config, ["kernels", "output", this.config.kernelSlug, "-p", outputDir, "-o", "-q"]);
    const read = (f: string) => readFile(join(outputDir, f), "utf8").catch(() => "");
    const logTail = (await read(`${this.config.kernelSlug.split("/")[1]}.log`)).slice(-1500);
    const raw = (await read("outputs/results.json")) || (await read("results.json"));
    const parsed = raw ? ResultsSchema.safeParse(JSON.parse(raw)) : null;
    return { results: parsed?.success ? parsed.data : null, outputDir, logTail };
  }
}
