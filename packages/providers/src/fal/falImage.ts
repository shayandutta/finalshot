import { DEFAULT_FAL_IMAGE_MODEL, FAL_IMAGE_MODELS, falImageUsd, type FalImageModel } from "@frameloop/shared";
import { z } from "zod";
import { PermanentError, type GenInput, type ProviderAdapter, type ProviderStatus } from "../types";
import { falResult, falStatus, falSubmit, type FalAuth } from "./queue";
import { seedanceRefusal } from "./seedance";
import { checkFalBudget, type FalBudget } from "./spend";
import { falUpload } from "./storage";

/**
 * Cheap setup (2026-11-29): portraits, place plates and keyframes on a fal image model (shared/falImage.ts: Seedream 5
 * Lite by default). Used by the worker for the keyframe-stage nodes of a film whose clips are on fal (H3 / mix).
 * References go up to fal storage (free; never inline: six 2K PNGs would pass the request size) in the worker's order
 * (people, products, place, style photo), capped at the model's maxRefs. Every finished image = one "fal" ledger line;
 * every submit checks FAL_MAX_USD first. Job id: "fimg:<request_id>@<endpoint>".
 */
export const FAL_IMAGE_JOB_PREFIX = "fimg:";
const Result = z.object({ images: z.array(z.object({ url: z.string().min(1) }).passthrough()).min(1) }).passthrough();

const ASPECTS: [string, number][] = [["16:9", 16 / 9], ["9:16", 9 / 16], ["1:1", 1], ["4:3", 4 / 3], ["3:4", 3 / 4], ["3:2", 3 / 2], ["2:3", 2 / 3], ["21:9", 21 / 9]];
/** The supported aspect closest to the requested size. Pure. */
export function falImageAspect(width: number, height: number): string {
  const r = width / height;
  return ASPECTS.reduce((best, a) => (Math.abs(Math.log(a[1] / r)) < Math.abs(Math.log(best[1] / r)) ? a : best))[0];
}

/**
 * Seedream's custom size: the requested aspect scaled up to its native minimum (2560x1440 pixels in area; fal llms.txt:
 * "native pixel range is 2560x1440 to 4096x4096"), multiples of 16, each side at most 4096. Pure.
 */
export function seedreamSize(width: number, height: number): { width: number; height: number } {
  const minArea = 2560 * 1440;
  const s = Math.max(1, Math.sqrt(minArea / (width * height)));
  const up = (x: number) => Math.min(4096, Math.ceil((x * s) / 16) * 16);
  return { width: up(width), height: up(height) };
}

export interface FalImageSpend { item: string; costUsd: number; source: string }

export class FalImageAdapter implements ProviderAdapter {
  readonly id: string;
  readonly capabilities: ProviderAdapter["capabilities"];
  readonly spendApp = "fal" as const;
  private readonly billed = new Set<string>();

  constructor(
    readonly model: FalImageModel,
    private readonly auth: FalAuth,
    private readonly budget?: FalBudget,
    /** one ledger line per finished image (the worker appends to out/spend/ledger.jsonl) */
    private readonly onSpend?: (s: FalImageSpend) => void,
    private readonly upload: (bytes: Buffer, i: number) => Promise<string> = (bytes, i) => falUpload(auth, bytes, "image/png", `ref-${i + 1}.png`),
  ) {
    this.id = `falimg:${model.key}`;
    this.capabilities = { kind: "image", imageRefs: model.maxRefs, pollMs: [2000, 3000, 5000] };
  }

  estimateCost(): number { return 0; }

  private refsOf(input: GenInput): Buffer[] {
    return input.refImages.filter((b) => b.length > 0).slice(0, this.model.maxRefs);
  }

  estimateUsd(input: GenInput): number {
    return falImageUsd(this.model, this.refsOf(input).length);
  }

  /** The endpoint this input goes to: edit with refs; text-to-image without (Kling O1 has none: the default model's). */
  endpoint(refs: number): { endpoint: string; model: FalImageModel; t2iFallback?: string } {
    if (refs > 0) return { endpoint: this.model.edit, model: this.model };
    if (this.model.t2i) return { endpoint: this.model.t2i, model: this.model };
    const d = FAL_IMAGE_MODELS[DEFAULT_FAL_IMAGE_MODEL]!;
    return { endpoint: d.t2i!, model: d, t2iFallback: `${this.model.key} has no text-to-image endpoint: ${d.key} made this reference image` };
  }

  /** The request body minus image_urls (the references are counted, never their links). Pure. */
  body(input: GenInput, refs: number): Record<string, unknown> {
    const { model } = this.endpoint(refs);
    const prompt = model.atImageRefs ? input.prompt.replace(/\bImage (\d+)\b/g, "@Image$1") : input.prompt;
    const size = model.size === "image_size"
      ? { image_size: seedreamSize(input.width, input.height) }
      : { aspect_ratio: falImageAspect(input.width, input.height), resolution: model.resolution ?? "1K" };
    return { prompt, ...size, num_images: 1, output_format: "png", ...(model.seed ? { seed: input.seed } : {}) };
  }

  describeRequest(input: GenInput): Record<string, unknown> {
    const refs = this.refsOf(input).length;
    const e = this.endpoint(refs);
    return { falImage: { model: e.endpoint, ...this.body(input, refs), refs, ...(input.refImages.length > refs ? { refsDropped: input.refImages.length - refs } : {}), estimateUsd: this.estimateUsd(input), ...(e.t2iFallback ? { t2iFallback: e.t2iFallback } : {}) } };
  }

  async submit(input: GenInput): Promise<{ providerJobId: string }> {
    checkFalBudget(this.budget, this.estimateUsd(input));
    const refs = this.refsOf(input);
    const { endpoint } = this.endpoint(refs.length);
    const image_urls = await Promise.all(refs.map((b, i) => this.upload(b, i)));
    const body = { ...this.body(input, refs.length), ...(refs.length ? { image_urls } : {}) };
    try {
      return { providerJobId: FAL_IMAGE_JOB_PREFIX + (await falSubmit(this.auth, endpoint, body)) };
    } catch (err) {
      const refusal = seedanceRefusal((err as Error).message);
      if (refusal) throw new PermanentError(refusal.replace(/^Seedance/, this.model.label));
      throw err;
    }
  }

  async getStatus(providerJobId: string): Promise<ProviderStatus> {
    if (!providerJobId.startsWith(FAL_IMAGE_JOB_PREFIX)) throw new PermanentError(`not a fal image job id: ${providerJobId}`);
    const id = providerJobId.slice(FAL_IMAGE_JOB_PREFIX.length);
    const s = await falStatus(this.auth, id);
    if (s.status !== "COMPLETED") return { state: s.status === "IN_QUEUE" ? "queued" : "running" };
    if (s.error) return { state: "failed", error: seedanceRefusal(s.error)?.replace(/^Seedance/, this.model.label) ?? `fal: ${s.error}` };
    const parsed = Result.safeParse(await falResult(this.auth, id));
    if (!parsed.success) return { state: "failed", error: "fal returned no image" };
    const endpoint = id.slice(id.indexOf("@") + 1);
    const priced = Object.values(FAL_IMAGE_MODELS).find((m) => m.edit === endpoint || m.t2i === endpoint) ?? this.model;
    const costUsd = priced.usdPerImage;
    // one ledger line per finished image (a re-poll of the same job in this process is not billed twice)
    if (!this.billed.has(id)) {
      this.billed.add(id);
      this.onSpend?.({ item: `${endpoint} image (${id.slice(0, id.indexOf("@"))})`, costUsd, source: priced.source });
    }
    return { state: "succeeded", outputUrl: parsed.data.images[0]!.url, costUsd };
  }

  async cancel(): Promise<boolean> { return false; } // a few seconds per image: nothing worth cancelling
}
