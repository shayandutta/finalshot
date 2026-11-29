import { describe, expect, it } from "vitest";
import { h3RefTokens, h3Usd, H3_USD_PER_SEC } from "@frameloop/shared";
import { ProviderRegistry } from "../registry";
import { PermanentError, type GenInput } from "../types";
import { FAL_H3_ID, FalH3Adapter, H3Adapter, H3_MAX_I2V_MODEL, H3_MAX_R2V_MODEL, H3_TURBO_I2V_MODEL, h3ReferenceShot } from "./h3";
import { FalPausedError } from "./spend";

// fakes only: no request ever leaves the process (fetchFn is a stub)
const input = (over: Partial<GenInput> = {}): GenInput => ({ nodeType: "shot_video", prompt: "she walks to the window", seed: 7, width: 1280, height: 720, durationSec: 5, refImages: [Buffer.from("keyframe")], params: {}, ...over });
const uri = (s: string) => `data:image/png;base64,${Buffer.from(s).toString("base64")}`;

function fakeFal(result: unknown = { video: { url: "https://v3.fal.media/files/out.mp4" }, seed: 7 }, opts: { submitStatus?: number; submitDetail?: string } = {}) {
  const sent: { url: string; method: string; body: unknown }[] = [];
  const fetchFn = (async (url: string, init?: RequestInit) => {
    const raw = init?.body;
    sent.push({ url, method: init?.method ?? "GET", body: typeof raw === "string" ? JSON.parse(raw) : raw });
    if (init?.method === "POST" && opts.submitStatus) return new Response(JSON.stringify({ detail: opts.submitDetail ?? "bad" }), { status: opts.submitStatus });
    if (init?.method === "POST") return new Response(JSON.stringify({ request_id: "req-h3" }), { status: 200 });
    if (url.endsWith("/status")) return new Response(JSON.stringify({ status: "COMPLETED" }), { status: 200 });
    return new Response(JSON.stringify(result), { status: 200 });
  }) as unknown as typeof fetch;
  return { sent, auth: { key: "test-key", fetchFn } };
}

describe("H3 prices (shared table, fal llms.txt 2026-11-29)", () => {
  it("Max $0.08/s and Turbo half at 768P, per requested second", () => {
    expect(H3_USD_PER_SEC[H3_MAX_R2V_MODEL]!["768P"]).toBe(0.08);
    expect(H3_USD_PER_SEC[H3_TURBO_I2V_MODEL]!["768P"]).toBe(0.04);
    expect(h3Usd(H3_TURBO_I2V_MODEL, "768P", 5)).toBeCloseTo(0.2, 6);
    expect(h3Usd(H3_MAX_I2V_MODEL, "480P", 5)).toBeCloseTo(0.25, 6);
    expect(h3Usd(H3_MAX_I2V_MODEL, "768P", 5, 99_999)).toBeCloseTo(0.4, 6); // tokens only bill on r2v
  });
  it("reference tokens past 4,096 cost $0.02/1k (fal's own example: 5 s 768p + 5 square images = $0.42048)", () => {
    expect(h3Usd(H3_MAX_R2V_MODEL, "768P", 5, 4 * 1024)).toBeCloseTo(0.4, 6);
    expect(h3Usd(H3_MAX_R2V_MODEL, "768P", 5, 5 * 1024)).toBeCloseTo(0.4205, 4);
    // start frame at 16:9 768p = 42 x 24 = 1,008 tokens
    expect(h3RefTokens({ images: 2, startFrame: true, aspect: "16:9" })).toBe(2048 + 1008);
  });
});

describe("H3 adapters on fal (fake fetch)", () => {
  it("Turbo i2v: keyframe as image_url, whole-second duration, 768P, expansion off, the seed", async () => {
    const fal = fakeFal();
    const a = new H3Adapter(H3_TURBO_I2V_MODEL, fal.auth);
    const { providerJobId } = await a.submit(input({ refImages: [Buffer.from("sheet"), Buffer.from("keyframe")], durationSec: 4.6 }));
    expect(providerJobId).toBe(`req-h3@${H3_TURBO_I2V_MODEL}`);
    expect(fal.sent[0]!.url).toBe(`https://queue.fal.run/${H3_TURBO_I2V_MODEL}`);
    const body = fal.sent[0]!.body as Record<string, unknown>;
    expect(body).toEqual({ duration: 5, resolution: "768P", prompt_expansion_mode: "disabled", seed: 7, prompt: "she walks to the window", image_url: uri("keyframe") });
    expect(a.estimateUsd(input())).toBeCloseTo(0.2, 6);
  });

  it("Max r2v: keyframe stays the first frame, the others go as reference_image_urls named Image 1..N, videos as reference_video_urls", async () => {
    const fal = fakeFal();
    const a = new H3Adapter(H3_MAX_R2V_MODEL, fal.auth);
    await a.submit(input({ refImages: [Buffer.from("mira"), Buffer.from("bottle"), Buffer.from("keyframe")], refLabels: [{ kind: "person", name: "Mira" }, { kind: "product", name: "Aqua bottle" }], params: { userRefs: ["person", "subject"], refVideoUrls: ["https://v3.fal.media/files/motion.mp4"], refVideoSec: 4 } }));
    const body = fal.sent[0]!.body as Record<string, unknown>;
    expect(fal.sent[0]!.url).toBe(`https://queue.fal.run/${H3_MAX_R2V_MODEL}`);
    expect(body.image_url).toBe(uri("keyframe"));
    expect(body.reference_image_urls).toEqual([uri("mira"), uri("bottle")]);
    expect(body.reference_video_urls).toEqual(["https://v3.fal.media/files/motion.mp4"]);
    expect(body.generate_audio).toBeUndefined();
    expect(String(body.prompt)).toMatch(/^Image 1 is Mira: .*Image 2 is the product \(Aqua bottle\).*Video 1: follow the motion/);
    // the stored request names references by count, never links
    const d = a.describeRequest(input({ refImages: [Buffer.from("mira"), Buffer.from("keyframe")], params: { refVideoUrls: ["https://secret.example/x.mp4"] } }));
    expect(JSON.stringify(d)).not.toContain("secret.example");
    expect(d).toMatchObject({ imageRefs: 1, referenceVideos: 1 });
  });

  it("r2v refuses without any reference (never a silent first-frame-only call)", async () => {
    const fal = fakeFal();
    const a = new H3Adapter(H3_MAX_R2V_MODEL, fal.auth);
    await expect(a.submit(input())).rejects.toBeInstanceOf(PermanentError);
    expect(fal.sent).toHaveLength(0);
  });

  it("stops at the fal cap before sending (FAL_MAX_USD)", async () => {
    const fal = fakeFal();
    const a = new H3Adapter(H3_TURBO_I2V_MODEL, fal.auth, { capUsd: 1, spentUsd: () => 0.9 });
    await expect(a.submit(input())).rejects.toBeInstanceOf(FalPausedError);
    expect(fal.sent).toHaveLength(0);
  });

  it("a content refusal is a PermanentError with a clear message (no paid retry, no swap)", async () => {
    const fal = fakeFal(undefined, { submitStatus: 422, submitDetail: "content policy violation" });
    const a = new H3Adapter(H3_TURBO_I2V_MODEL, fal.auth);
    await expect(a.submit(input())).rejects.toThrow(/MiniMax H3 refused this shot/);
  });

  it("result: the video url, no last frame; actual $ from the requested seconds + fal's reported reference tokens", async () => {
    const fal = fakeFal({ video: { url: "https://v3.fal.media/files/out.mp4" }, seed: 1, reference_tokens: 6144 });
    const a = new H3Adapter(H3_MAX_R2V_MODEL, fal.auth);
    const id = `req-h3@${H3_MAX_R2V_MODEL}`;
    const s = await a.getStatus(id);
    expect(s).toEqual({ state: "succeeded", outputUrl: "https://v3.fal.media/files/out.mp4" });
    // asked 5 s, fal returned 5.6 s: billed 5 s; tokens 6144 -> +2048 x $0.02/1k
    expect(a.actualUsd(id, { width: 1366, height: 768, seconds: 5.6 }, { durationSec: 5 })).toBeCloseTo(0.4 + 0.04096, 4);
    expect(a.ledgerSource()).toMatch(/H3_USD_PER_SEC/);
  });

  it("a result without a video fails the job", async () => {
    const a = new H3Adapter(H3_TURBO_I2V_MODEL, fakeFal({ nope: 1 }).auth);
    expect(await a.getStatus(`req-h3@${H3_TURBO_I2V_MODEL}`)).toEqual({ state: "failed", error: "fal returned no video" });
  });
});

describe("cheapest route (fal:h3)", () => {
  it("the user's references -> Max r2v, a prompt-only shot -> Turbo i2v", async () => {
    const fal = fakeFal();
    const router = new FalH3Adapter(new H3Adapter(H3_MAX_R2V_MODEL, fal.auth), new H3Adapter(H3_TURBO_I2V_MODEL, fal.auth));
    expect(h3ReferenceShot({ userRefs: ["person"] })).toBe(true);
    expect(h3ReferenceShot({ userRefs: [] })).toBe(false);
    expect(h3ReferenceShot({})).toBe(false);
    expect(router.pick({ params: { userRefs: ["place"] } }).model).toBe(H3_MAX_R2V_MODEL);
    expect(router.pick({ params: {} }).model).toBe(H3_TURBO_I2V_MODEL);
    expect(router.estimateUsd(input())).toBeCloseTo(0.2, 6);
    // planned refs before the job (API estimate): 1 image + the start frame = 2,032 tokens, inside the included 4,096
    expect(router.estimateUsd(input({ refImages: [Buffer.alloc(0)], params: { userRefs: ["person"] } }))).toBeCloseTo(0.4, 6);
    expect(router.describeRequest(input()).route).toMatch(/Turbo/);
    await router.submit(input({ refImages: [Buffer.from("mira"), Buffer.from("keyframe")], params: { userRefs: ["person"] } }));
    await router.submit(input());
    expect(fal.sent.map((s) => s.url)).toEqual([`https://queue.fal.run/${H3_MAX_R2V_MODEL}`, `https://queue.fal.run/${H3_TURBO_I2V_MODEL}`]);
    // polling and cost follow the model named in the job id
    expect(router.actualUsd(`x@${H3_TURBO_I2V_MODEL}`, { width: 1366, height: 768, seconds: 5.4 }, { durationSec: 5 })).toBeCloseTo(0.2, 6);
  });

  it("is registered with FAL_KEY in a real mode, never in mock mode or without the key", () => {
    const paid = { fal: { key: "k" }, draftModel: "bytedance/seedance-2.0/fast/image-to-video", finalModel: "bytedance/seedance-2.0/image-to-video", openai: { apiKey: "" } } as never;
    const r = new ProviderRegistry("free", { paid });
    expect(r.has(FAL_H3_ID)).toBe(true);
    expect(r.has(`fal:${H3_MAX_R2V_MODEL}`) && r.has(`fal:${H3_TURBO_I2V_MODEL}`) && r.has(`fal:${H3_MAX_I2V_MODEL}`)).toBe(true);
    expect(r.has("fal:mix")).toBe(true);
    expect(new ProviderRegistry("mock", { paid }).has(FAL_H3_ID)).toBe(false);
    expect(new ProviderRegistry("free", { paid: { ...(paid as object), fal: { key: "" } } as never }).has(FAL_H3_ID)).toBe(false);
  });
});
