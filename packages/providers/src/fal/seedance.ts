import { aspectOf, estimateCredits, seedanceDims, seedanceUsd } from "@frameloop/shared";
import { z } from "zod";
import { PermanentError, type GenInput, type ProviderAdapter, type ProviderStatus } from "../types";
import { falResult, falStatus, falSubmit, parseFalJobId, type FalAuth } from "./queue";

const Result = z.object({ video: z.object({ url: z.string().url() }) }).passthrough();

/** Seedance needs 4-15 s. */
const secondsFor = (input: GenInput) => Math.min(15, Math.max(4, Math.round(input.durationSec ?? 5)));

/**
 * ByteDance Seedance 2.0 on fal (PAID_MODELS.md). Image-to-video: the keyframe
 * is the exact first frame (identity is already in it); audio on. One adapter
 * per tier: draft = Fast @ 480p, final = Standard @ 720p. fal has no seed input.
 */
export class SeedanceAdapter implements ProviderAdapter {
  readonly id: string;
  readonly capabilities = { kind: "video" as const, imageRefs: 1, maxDurationSec: 15, audio: true, pollMs: [5000, 10000, 15000] };

  constructor(readonly model: string, readonly resolution: "480p" | "720p", private readonly auth: FalAuth) {
    this.id = `fal:${model}`;
  }

  estimateCost(input: GenInput): number {
    return estimateCredits(input.nodeType, input.params);
  }

  estimateUsd(input: GenInput): number {
    const d = seedanceDims(this.resolution, aspectOf(input.width, input.height));
    return seedanceUsd(this.model, d.width, d.height, secondsFor(input));
  }

  /** The exact fal request (minus the image bytes), stored per job. */
  describeRequest(input: GenInput): Record<string, unknown> {
    return { model: this.model, prompt: input.prompt, resolution: this.resolution, duration: String(secondsFor(input)), aspect_ratio: aspectOf(input.width, input.height), generate_audio: true };
  }

  async submit(input: GenInput): Promise<{ providerJobId: string }> {
    const keyframe = input.refImages[0];
    if (this.model.includes("image-to-video") && !keyframe) throw new PermanentError("image-to-video needs the keyframe");
    const { model: _m, ...params } = this.describeRequest(input);
    const body = { ...params, ...(keyframe ? { image_url: `data:image/png;base64,${keyframe.toString("base64")}` } : {}) };
    return { providerJobId: await falSubmit(this.auth, this.model, body) };
  }

  async getStatus(providerJobId: string): Promise<ProviderStatus> {
    const s = await falStatus(this.auth, providerJobId);
    if (s.status !== "COMPLETED") return { state: s.status === "IN_QUEUE" ? "queued" : "running" };
    if (s.error) return { state: "failed", error: `fal: ${s.error}` };
    const parsed = Result.safeParse(await falResult(this.auth, providerJobId));
    if (!parsed.success) return { state: "failed", error: "fal returned no video" };
    return { state: "succeeded", outputUrl: parsed.data.video.url };
  }

  /** Actual cost from the real clip (fal returns no price): output pixels x seconds x rate. */
  static actualUsd(providerJobId: string, width: number, height: number, seconds: number): number {
    return seedanceUsd(parseFalJobId(providerJobId).model, width, height, seconds);
  }
}
