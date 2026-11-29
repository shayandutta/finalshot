import { describe, expect, it } from "vitest";
import { FAL_IMAGE_MODELS } from "@frameloop/shared";
import type { GenInput } from "../types";
import { FAL_IMAGE_JOB_PREFIX, FalImageAdapter, falImageAspect, seedreamSize, type FalImageSpend } from "./falImage";
import { FalPausedError } from "./spend";

/** Fakes only: a fake fetch stands in for fal (no network, no spend). */
const input = (over: Partial<GenInput> = {}): GenInput => ({ nodeType: "shot_keyframe", prompt: "Image 1 is Mira. Image 2 is the bottle. Mira lifts it.", seed: 7, width: 1344, height: 768, refImages: [Buffer.from("mira"), Buffer.from("bottle"), Buffer.from("cafe")], params: {}, ...over });

function fakeFal(result: unknown = { images: [{ url: "https://v3.fal.media/files/out.png" }], seed: 1 }) {
  const sent: { url: string; method: string; body: unknown }[] = [];
  let n = 0;
  const fetchFn = (async (url: string, init?: RequestInit) => {
    const raw = init?.body;
    sent.push({ url, method: init?.method ?? "GET", body: typeof raw === "string" ? JSON.parse(raw) : raw });
    if (url.includes("/storage/upload/initiate")) return new Response(JSON.stringify({ upload_url: `https://up.example/signed/${++n}`, file_url: `https://v3.fal.media/files/ref-${n}.png` }), { status: 200 });
    if (init?.method === "PUT") return new Response("", { status: 200 });
    if (url.endsWith("/status")) return new Response(JSON.stringify({ status: "COMPLETED" }), { status: 200 });
    if (url.includes("/requests/")) return new Response(JSON.stringify(result), { status: 200 });
    return new Response(JSON.stringify({ request_id: "req-1" }), { status: 200 });
  }) as unknown as typeof fetch;
  return { sent, auth: { key: "test-key", fetchFn } };
}
const submits = (sent: { url: string; method: string; body: unknown }[]) => sent.filter((s) => s.url.startsWith("https://queue.fal.run/") && s.method === "POST");

describe("fal image adapter (keyframe stage)", () => {
  it("Seedream: refs uploaded in order and sent as image_urls to the edit endpoint; PNG at Seedream's native size", async () => {
    const fal = fakeFal();
    const a = new FalImageAdapter(FAL_IMAGE_MODELS["seedream5-lite"]!, fal.auth);
    const { providerJobId } = await a.submit(input());
    expect(providerJobId).toBe(`${FAL_IMAGE_JOB_PREFIX}req-1@fal-ai/bytedance/seedream/v5/lite/edit`);
    const [sub] = submits(fal.sent);
    expect(sub!.url).toBe("https://queue.fal.run/fal-ai/bytedance/seedream/v5/lite/edit");
    const body = sub!.body as Record<string, unknown>;
    expect(body.image_urls).toEqual(["https://v3.fal.media/files/ref-1.png", "https://v3.fal.media/files/ref-2.png", "https://v3.fal.media/files/ref-3.png"]);
    expect(body).toMatchObject({ prompt: input().prompt, num_images: 1, output_format: "png" });
    expect(body.seed).toBeUndefined(); // Seedream takes no seed
    const size = body.image_size as { width: number; height: number };
    expect(size.width * size.height).toBeGreaterThanOrEqual(2560 * 1440);
    expect(size.width % 16 + size.height % 16).toBe(0);
    // the job record: refs by count, never links
    expect(JSON.stringify(a.describeRequest(input()))).not.toContain("fal.media");
  });

  it("no refs -> the text-to-image endpoint, no image_urls", async () => {
    const fal = fakeFal();
    const a = new FalImageAdapter(FAL_IMAGE_MODELS["seedream5-lite"]!, fal.auth);
    await a.submit(input({ nodeType: "location_ref", refImages: [] }));
    const [sub] = submits(fal.sent);
    expect(sub!.url).toBe("https://queue.fal.run/fal-ai/bytedance/seedream/v5/lite/text-to-image");
    expect((sub!.body as Record<string, unknown>).image_urls).toBeUndefined();
    expect(fal.sent.some((s) => s.url.includes("/storage/"))).toBe(false);
  });

  it("Kling O1: @Image refs in the prompt, aspect + 1K; no text-to-image endpoint -> the default's, recorded", async () => {
    const fal = fakeFal();
    const a = new FalImageAdapter(FAL_IMAGE_MODELS["kling-o1"]!, fal.auth);
    await a.submit(input());
    const body = submits(fal.sent)[0]!.body as Record<string, unknown>;
    expect(body.prompt).toBe("@Image1 is Mira. @Image2 is the bottle. Mira lifts it.");
    expect(body).toMatchObject({ aspect_ratio: "16:9", resolution: "1K" });
    const rec = a.describeRequest(input({ refImages: [] })).falImage as Record<string, unknown>;
    expect(rec.model).toBe("fal-ai/bytedance/seedream/v5/lite/text-to-image");
    expect(rec.t2iFallback).toMatch(/kling-o1 has no text-to-image/);
    expect(a.estimateUsd(input())).toBe(0.028);
    expect(a.estimateUsd(input({ refImages: [] }))).toBe(0.035);
  });

  it("Nano Banana 2 sends the seed and 2K; refs above the model's cap are dropped and counted", () => {
    const a = new FalImageAdapter(FAL_IMAGE_MODELS["nano-banana-2"]!, { key: "k" });
    const many = input({ refImages: Array.from({ length: 16 }, (_, i) => Buffer.from(`r${i}`)) });
    const rec = a.describeRequest(many).falImage as Record<string, unknown>;
    expect(rec).toMatchObject({ seed: 7, resolution: "2K", refs: 14, refsDropped: 2, estimateUsd: 0.12 });
  });

  it("FAL_MAX_USD: over the cap -> FalPausedError before anything is uploaded or sent", async () => {
    const fal = fakeFal();
    const a = new FalImageAdapter(FAL_IMAGE_MODELS["seedream5-lite"]!, fal.auth, { capUsd: 1, spentUsd: () => 0.99 });
    await expect(a.submit(input())).rejects.toBeInstanceOf(FalPausedError);
    expect(fal.sent).toEqual([]);
  });

  it("finished image: output URL + price, ONE ledger line per job (a re-poll is not billed twice)", async () => {
    const fal = fakeFal();
    const lines: FalImageSpend[] = [];
    const a = new FalImageAdapter(FAL_IMAGE_MODELS["seedream5-lite"]!, fal.auth, undefined, (s) => lines.push(s));
    const id = `${FAL_IMAGE_JOB_PREFIX}req-1@fal-ai/bytedance/seedream/v5/lite/edit`;
    expect(await a.getStatus(id)).toEqual({ state: "succeeded", outputUrl: "https://v3.fal.media/files/out.png", costUsd: 0.035 });
    await a.getStatus(id);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ costUsd: 0.035, item: expect.stringContaining("seedream/v5/lite/edit"), source: expect.stringContaining("2026-11-29") });
  });

  it("a fal result without images fails the attempt (no ledger line)", async () => {
    const fal = fakeFal({ images: [] });
    const lines: FalImageSpend[] = [];
    const a = new FalImageAdapter(FAL_IMAGE_MODELS["seedream5-lite"]!, fal.auth, undefined, (s) => lines.push(s));
    expect((await a.getStatus(`${FAL_IMAGE_JOB_PREFIX}req-1@fal-ai/bytedance/seedream/v5/lite/edit`)).state).toBe("failed");
    expect(lines).toEqual([]);
  });

  it("sizes", () => {
    expect(falImageAspect(768, 1344)).toBe("9:16");
    expect(falImageAspect(1024, 1024)).toBe("1:1");
    expect(seedreamSize(1024, 1024)).toEqual({ width: 1920, height: 1920 });
  });
});
