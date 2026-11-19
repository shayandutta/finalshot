import { estimateCredits } from "@frameloop/shared";
import { writeFile } from "node:fs/promises";
import { z } from "zod";
import { createMockJob, mockPath, readState, writeState } from "../local/jobStore";
import { PermanentError, ProviderQuotaError, TransientError, type GenInput, type ProviderAdapter } from "../types";
import { ensurePng, shrinkTo512 } from "./images";
import { estimateNeuronsFor, type NeuronBudget } from "./neurons";

export const CF_MAX_REFS = 4;

export interface CloudflareOptions {
  accountId: string;
  apiToken: string;
  model: string; // e.g. @cf/black-forest-labs/flux-2-klein-4b (from env)
  budget?: NeuronBudget; // the worker passes one; the API only estimates
  fetchFn?: typeof fetch; // injectable for tests
}

// Cloudflare's REST envelope. Validated: provider responses are external input.
const CfResponse = z.object({
  success: z.boolean(),
  result: z.object({ image: z.string().min(1) }).nullish(),
  errors: z.array(z.object({ message: z.string() })).default([]),
});

/**
 * Images on Cloudflare Workers AI, FLUX.2 [klein] 4B (SPEC_ADDENDUM A4).
 * multipart/form-data: prompt, width, height, seed, input_image_0..3 (binary,
 * <= 512x512) -> base64 image. The call is synchronous, so submit() does the
 * whole call and stores the result; getStatus() then reports it (same
 * submit/poll interface as every other adapter).
 */
export class CloudflareImageAdapter implements ProviderAdapter {
  readonly id: string;
  readonly capabilities = { kind: "image" as const, imageRefs: CF_MAX_REFS };

  constructor(private readonly opts: CloudflareOptions) {
    this.id = `cf:${opts.model}`;
  }

  estimateCost(input: GenInput): number {
    return estimateCredits(input.nodeType, input.params);
  }

  async submit(input: GenInput): Promise<{ providerJobId: string }> {
    const { accountId, apiToken, model, budget } = this.opts;
    if (!accountId || !apiToken) throw new PermanentError("CF_ACCOUNT_ID / CF_API_TOKEN are not set");

    const refs = await Promise.all(input.refImages.slice(0, CF_MAX_REFS).map(shrinkTo512));
    const neurons = estimateNeuronsFor(this.opts.model, input.width, input.height, refs.length);
    if (budget && !(await budget.reserve(neurons))) {
      throw new ProviderQuotaError(`Cloudflare daily neuron budget reached (${budget.dailyBudget}); resumes after reset`);
    }

    const form = new FormData();
    form.append("prompt", input.prompt);
    form.append("width", String(input.width));
    form.append("height", String(input.height));
    form.append("seed", String(input.seed));
    refs.forEach((img, i) => form.append(`input_image_${i}`, new Blob([new Uint8Array(img)], { type: "image/png" }), `ref${i}.png`));

    let res: Response;
    try {
      res = await (this.opts.fetchFn ?? fetch)(`https://api.cloudflare.com/client/v4/accounts/${accountId}/ai/run/${model}`, {
        method: "POST",
        headers: { Authorization: `Bearer ${apiToken}` }, // fetch sets the multipart boundary itself
        body: form,
        signal: AbortSignal.timeout(120_000),
      });
    } catch (err) {
      throw new TransientError(`Cloudflare request failed: ${(err as Error).message}`);
    }

    const body = CfResponse.safeParse(await res.json().catch(() => null));
    const message = body.success ? body.data.errors.map((e) => e.message).join("; ") : `HTTP ${res.status}`;
    if (res.status === 429) throw new ProviderQuotaError(`Cloudflare free limit reached: ${message}`);
    if (res.status >= 500) throw new TransientError(`Cloudflare ${res.status}: ${message}`);
    if (!res.ok || !body.success || !body.data.success || !body.data.result) {
      throw new PermanentError(`Cloudflare rejected the request (${res.status}): ${message || "no image returned"}`);
    }

    const png = await ensurePng(Buffer.from(body.data.result.image, "base64"));
    const id = await createMockJob("cf");
    const file = mockPath(`${id}.png`);
    await writeFile(file, png);
    await writeState(id, { state: "succeeded", outputUrl: `file://${file}`, startedAt: Date.now() });
    return { providerJobId: id };
  }

  getStatus(providerJobId: string) {
    return readState(providerJobId);
  }
}
