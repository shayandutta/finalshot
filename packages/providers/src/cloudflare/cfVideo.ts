import { writeFile } from "node:fs/promises";
import { createMockJob, mockPath, readState, writeState } from "../local/jobStore";
import { PermanentError, type GenInput, type ProviderAdapter } from "../types";

/**
 * Cloudflare AI video (the newer unified catalog, /ai/models/...), Budget preset. Same Cloudflare
 * account and token as the images. Billed per second (not from the free neurons), so billing may
 * need to be enabled on the account. POST /accounts/{id}/ai/run {model, input}: the response comes
 * back when the video is done, so it runs in the background and getStatus reads the local job.
 * Prices from the model pages (2026-11-20).
 */
export type CfVideoModel = "lightricks/ltx-2-5-fast" | "bytedance/seedance-2.0";

export const CF_VIDEO: Record<CfVideoModel, { usdPerSec: number; resolution: (aspect: "16:9" | "9:16" | "1:1") => string; durations: number[]; label: string }> = {
  // 720p tier ($0.09/s); the image must be an HTTPS link (we pass an R2 presigned URL)
  "lightricks/ltx-2-5-fast": { usdPerSec: 0.09, resolution: (a) => (a === "9:16" ? "720x1280" : "1280x720"), durations: [2, 3, 4, 5, 6, 8, 10, 12, 14, 16, 18, 20], label: "LTX-2.5 fast (720p, audio)" },
  // 480p tier ($0.07/s, image input); the image may be a data URI
  "bytedance/seedance-2.0": { usdPerSec: 0.07, resolution: () => "480p", durations: [4, 5, 6, 7, 8, 9, 10, 11, 12], label: "Seedance 2.0 (480p, audio)" },
};

export interface CfVideoOptions {
  accountId: string;
  apiToken: string;
  model: CfVideoModel;
  /** HTTPS link for an image (LTX needs one): an R2 presigned GET. Missing -> LTX cannot run. */
  imageUrl?: (png: Buffer) => Promise<string>;
  fetchFn?: typeof fetch;
}

const aspectOf = (w: number, h: number): "16:9" | "9:16" | "1:1" => (w === h ? "1:1" : w > h ? "16:9" : "9:16");
const roundUp = (secs: number, allowed: number[]) => allowed.find((d) => d >= secs) ?? allowed.at(-1)!;

export class CloudflareVideoAdapter implements ProviderAdapter {
  readonly id: string;
  readonly capabilities = { kind: "video" as const, imageRefs: 1, maxDurationSec: 12, audio: true, pollMs: [5000, 10000, 15000] };

  constructor(private readonly opts: CfVideoOptions) {
    this.id = `cfv:${opts.model}`;
  }

  private seconds(input: GenInput) {
    return roundUp(input.durationSec ?? 5, CF_VIDEO[this.opts.model].durations);
  }
  estimateCost(): number {
    return 0;
  }
  estimateUsd(input: GenInput): number {
    return Math.round(this.seconds(input) * CF_VIDEO[this.opts.model].usdPerSec * 10_000) / 10_000;
  }
  describeRequest(input: GenInput) {
    return { model: this.opts.model, prompt: input.prompt, duration: this.seconds(input), resolution: CF_VIDEO[this.opts.model].resolution(aspectOf(input.width, input.height)), generate_audio: true };
  }

  async submit(input: GenInput): Promise<{ providerJobId: string }> {
    const keyframe = input.refImages[0];
    if (!keyframe) throw new PermanentError("image-to-video needs the keyframe");
    const { model } = this.opts;
    let imageField: Record<string, string>;
    if (model === "lightricks/ltx-2-5-fast") {
      if (!this.opts.imageUrl) throw new PermanentError("LTX-2.5 on Cloudflare needs an HTTPS image link: set the R2_* lines in .env");
      imageField = { image_uri: await this.opts.imageUrl(keyframe) };
    } else {
      imageField = { image: `data:image/png;base64,${keyframe.toString("base64")}` };
    }
    const id = await createMockJob("cfv");
    const usd = this.estimateUsd(input);
    const { model: _model, ...fields } = this.describeRequest(input); // `model` goes next to `input`, never inside it
    void this.run(id, { ...fields, ...imageField, ...(model === "bytedance/seedance-2.0" ? { seed: input.seed } : { fps: 24 }) }, usd);
    return { providerJobId: id };
  }

  private async run(id: string, input: Record<string, unknown>, usd: number) {
    try {
      const url = `https://api.cloudflare.com/client/v4/accounts/${this.opts.accountId}/ai/run`;
      const res = await (this.opts.fetchFn ?? fetch)(url, {
        method: "POST",
        headers: { Authorization: `Bearer ${this.opts.apiToken}`, "Content-Type": "application/json" },
        body: JSON.stringify({ model: this.opts.model, input }),
        signal: AbortSignal.timeout(15 * 60_000),
      });
      const body = (await res.json().catch(() => ({}))) as { result?: { video?: string }; video?: string; errors?: { message?: string }[]; state?: string };
      if (!res.ok) {
        const msg = body.errors?.map((e) => e.message).join("; ") || `HTTP ${res.status}`;
        const billing = /billing|payment|paid plan|credit/i.test(msg) ? " (enable billing for Workers AI / AI Gateway on the Cloudflare account)" : "";
        throw new Error(`Cloudflare video: ${msg}${billing}`);
      }
      const video = body.result?.video ?? body.video;
      if (!video) throw new Error(`Cloudflare video: no video in the response (state ${body.state ?? "?"})`);
      const mp4 = Buffer.from(await (await (this.opts.fetchFn ?? fetch)(video)).arrayBuffer());
      const file = mockPath(`${id}.mp4`);
      await writeFile(file, mp4);
      await writeState(id, { state: "succeeded", outputUrl: `file://${file}`, costUsd: usd, startedAt: Date.now() });
    } catch (err) {
      await writeState(id, { state: "failed", error: (err as Error).message.slice(0, 500), startedAt: Date.now() });
    }
  }

  getStatus(providerJobId: string) {
    return readState(providerJobId);
  }
}
