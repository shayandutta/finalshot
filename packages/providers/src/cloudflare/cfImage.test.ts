import { describe, expect, it } from "vitest";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { PermanentError, ProviderQuotaError, TransientError, type GenInput } from "../types";
import { CloudflareImageAdapter } from "./cfImage";
import type { NeuronBudget } from "./neurons";

const run = promisify(execFile);

/** A real image made with ffmpeg, in the given format. */
async function image(size: string, ext: "png" | "jpg"): Promise<Buffer> {
  const dir = await mkdtemp(join(tmpdir(), "fl-cf-"));
  try {
    const out = join(dir, `i.${ext}`);
    await run("ffmpeg", ["-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", `testsrc=s=${size}`, "-frames:v", "1", out]);
    return await readFile(out);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

const input = (refImages: Buffer[]): GenInput => ({
  nodeType: "shot_keyframe", prompt: "wide shot, she turns", seed: 42, width: 832, height: 480, refImages, params: { action: "x", camera: "wide" },
});
const budget = (allow: boolean): NeuronBudget & { reserved: number[] } => {
  const reserved: number[] = [];
  return { dailyBudget: 9000, reserved, reserve: async (n) => (reserved.push(n), allow), usedToday: async () => 0 };
};

/** Fake fetch: records the request, answers with the given status and JSON. */
function fakeFetch(status: number, json: unknown) {
  const calls: { url: string; form: FormData; auth: string }[] = [];
  const fn = (async (url: string, init: RequestInit) => {
    calls.push({ url, form: init.body as FormData, auth: (init.headers as Record<string, string>).Authorization! });
    return new Response(JSON.stringify(json), { status });
  }) as unknown as typeof fetch;
  return { fn, calls };
}

const adapter = (fetchFn: typeof fetch, b?: NeuronBudget) =>
  new CloudflareImageAdapter({ accountId: "acct", apiToken: "secret-token", model: "@cf/black-forest-labs/flux-2-klein-4b", budget: b, fetchFn });

describe("CloudflareImageAdapter", () => {
  it("sends multipart prompt, size, seed and at most 4 refs; stores the result as PNG", async () => {
    const ok = fakeFetch(200, { success: true, result: { image: (await image("832x480", "jpg")).toString("base64") }, errors: [] });
    const b = budget(true);
    const refs = await Promise.all([1, 2, 3, 4, 5].map(() => image("1024x768", "png")));
    const a = adapter(ok.fn, b);

    const { providerJobId } = await a.submit(input(refs));
    const { url, form, auth } = ok.calls[0]!;
    expect(url).toBe("https://api.cloudflare.com/client/v4/accounts/acct/ai/run/@cf/black-forest-labs/flux-2-klein-4b");
    expect(auth).toBe("Bearer secret-token");
    expect([form.get("prompt"), form.get("width"), form.get("height"), form.get("seed")]).toEqual(["wide shot, she turns", "832", "480", "42"]);
    expect([0, 1, 2, 3, 4].map((i) => form.has(`input_image_${i}`))).toEqual([true, true, true, true, false]);
    expect(b.reserved).toEqual([2 * 26.05 + 4 * 5.37].map((n) => Math.round(n * 100) / 100));

    const status = await a.getStatus(providerJobId);
    expect(status.state).toBe("succeeded");
    const png = await readFile(fileURLToPath(status.outputUrl!));
    expect(png.subarray(1, 4).toString()).toBe("PNG"); // JPEG answer converted
  });

  it("refuses before calling Cloudflare when the neuron budget is used up", async () => {
    const ok = fakeFetch(200, {});
    await expect(adapter(ok.fn, budget(false)).submit(input([]))).rejects.toBeInstanceOf(ProviderQuotaError);
    expect(ok.calls).toHaveLength(0);
  });

  it("maps 429 to quota, 5xx to transient, 4xx to permanent with Cloudflare's message", async () => {
    const err = (status: number) => adapter(fakeFetch(status, { success: false, errors: [{ message: "bad field: seed" }] }).fn).submit(input([]));
    await expect(err(429)).rejects.toBeInstanceOf(ProviderQuotaError);
    await expect(err(503)).rejects.toBeInstanceOf(TransientError);
    await expect(err(400)).rejects.toThrow(PermanentError);
    await expect(err(400)).rejects.toThrow("bad field: seed");
  });

  it("fails clearly without credentials", async () => {
    const a = new CloudflareImageAdapter({ accountId: "", apiToken: "", model: "m" });
    await expect(a.submit(input([]))).rejects.toThrow("CF_ACCOUNT_ID");
  });
});
