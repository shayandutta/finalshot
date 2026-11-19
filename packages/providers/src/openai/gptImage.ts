import { aspectOf, estimateCredits, GPT_IMAGE_INPUT_IMAGE_USD, GPT_IMAGE_TOKENS_USD, GPT_IMAGE_USD, gptImageSize, round4 } from "@frameloop/shared";
import { writeFile } from "node:fs/promises";
import { z } from "zod";
import { ensurePng } from "../cloudflare/images";
import { ffmpeg } from "../mock/ffmpeg";
import { createMockJob, mockPath, readState, writeState } from "../local/jobStore";
import { PermanentError, ProviderQuotaError, TransientError, type GenInput, type ProviderAdapter } from "../types";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const Reply = z.object({
  data: z.array(z.object({ b64_json: z.string() })).min(1),
  usage: z.object({ input_tokens_details: z.object({ text_tokens: z.number(), image_tokens: z.number() }).partial().optional(), output_tokens: z.number().optional() }).partial().optional(),
});

export interface OpenAiOptions { apiKey: string; model: string; quality: "low" | "medium" | "high"; fetchFn?: typeof fetch }

/** Master sizes the film uses (both video tiers reuse the same keyframe). */
const MASTER = { "16:9": "1280:720", "9:16": "720:1280", "1:1": "1024:1024" } as const;

/** Crop to the exact aspect, then scale to the master size (gpt-image only has a few fixed sizes). */
async function fitToAspect(png: Buffer, aspect: keyof typeof MASTER): Promise<Buffer> {
  const dir = await mkdtemp(join(tmpdir(), "fl-gpt-"));
  try {
    const [w, h] = MASTER[aspect].split(":").map(Number) as [number, number];
    await writeFile(join(dir, "in.png"), png);
    await ffmpeg(["-i", join(dir, "in.png"), "-vf", `crop='min(iw,ih*${w}/${h})':'min(ih,iw*${h}/${w})',scale=${w}:${h}`, "-frames:v", "1", join(dir, "out.png")]);
    return await readFile(join(dir, "out.png"));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/**
 * OpenAI gpt-image-2 (PAID_MODELS.md): character sheets and locations from text;
 * keyframes as an EDIT with the character sheet(s) + location ref as input images,
 * so the first frame of every shot already has the right face, outfit and set.
 * Synchronous API, so submit() does the call and getStatus() reports it.
 */
export class GptImageAdapter implements ProviderAdapter {
  readonly id: string;
  readonly capabilities = { kind: "image" as const, imageRefs: 4 };

  constructor(private readonly opts: OpenAiOptions) {
    this.id = `openai:${opts.model}`;
  }

  estimateCost(input: GenInput): number {
    return estimateCredits(input.nodeType, input.params);
  }

  estimateUsd(input: GenInput): number {
    const size = gptImageSize(aspectOf(input.width, input.height));
    return round4((GPT_IMAGE_USD[size] ?? 0.08) + Math.min(input.refImages.length, 4) * GPT_IMAGE_INPUT_IMAGE_USD);
  }

  describeRequest(input: GenInput): Record<string, unknown> {
    return { model: this.opts.model, prompt: input.prompt, size: gptImageSize(aspectOf(input.width, input.height)), quality: this.opts.quality, referenceImages: Math.min(input.refImages.length, 4), endpoint: input.refImages.length ? "images/edits" : "images/generations" };
  }

  async submit(input: GenInput): Promise<{ providerJobId: string }> {
    if (!this.opts.apiKey) throw new PermanentError("OPENAI_API_KEY is not set");
    const req = this.describeRequest(input);
    const refs = input.refImages.slice(0, 4);
    const url = `https://api.openai.com/v1/images/${refs.length ? "edits" : "generations"}`;
    let body: BodyInit;
    const headers: Record<string, string> = { Authorization: `Bearer ${this.opts.apiKey}` };
    if (refs.length) {
      const form = new FormData();
      form.append("model", this.opts.model);
      form.append("prompt", input.prompt);
      form.append("size", String(req.size));
      form.append("quality", this.opts.quality);
      refs.forEach((img, i) => form.append("image[]", new Blob([new Uint8Array(img)], { type: "image/png" }), `ref${i}.png`));
      body = form;
    } else {
      headers["Content-Type"] = "application/json";
      body = JSON.stringify({ model: this.opts.model, prompt: input.prompt, size: req.size, quality: this.opts.quality });
    }

    let res: Response;
    try {
      res = await (this.opts.fetchFn ?? fetch)(url, { method: "POST", headers, body, signal: AbortSignal.timeout(180_000) });
    } catch (err) {
      throw new TransientError(`OpenAI request failed: ${(err as Error).message}`);
    }
    const json = await res.json().catch(() => null);
    const msg = (json as { error?: { message?: string } } | null)?.error?.message ?? `HTTP ${res.status}`;
    if (res.status === 429) throw new ProviderQuotaError(`OpenAI rate limit: ${msg}`);
    if (res.status >= 500) throw new TransientError(`OpenAI ${res.status}: ${msg}`);
    const parsed = Reply.safeParse(json);
    if (!res.ok || !parsed.success) throw new PermanentError(`OpenAI rejected the request (${res.status}): ${msg}`);

    const u = parsed.data.usage;
    const costUsd = u?.output_tokens
      ? round4((u.input_tokens_details?.text_tokens ?? 0) * GPT_IMAGE_TOKENS_USD.textInput + (u.input_tokens_details?.image_tokens ?? 0) * GPT_IMAGE_TOKENS_USD.imageInput + u.output_tokens * GPT_IMAGE_TOKENS_USD.output)
      : this.estimateUsd(input);
    const png = await fitToAspect(await ensurePng(Buffer.from(parsed.data.data[0]!.b64_json, "base64")), aspectOf(input.width, input.height));
    const id = await createMockJob("oai");
    const file = mockPath(`${id}.png`);
    await writeFile(file, png);
    await writeState(id, { state: "succeeded", outputUrl: `file://${file}`, costUsd, startedAt: Date.now() });
    return { providerJobId: id };
  }

  getStatus(providerJobId: string) {
    return readState(providerJobId);
  }
}
