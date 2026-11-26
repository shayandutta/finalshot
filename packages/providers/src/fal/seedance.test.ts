import { appendFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { seedanceUsd } from "@frameloop/shared";
import { ProviderRegistry, SEEDANCE_REFERENCE_MODEL } from "../registry";
import { PermanentError, type GenInput } from "../types";
import { SeedanceAdapter, seedanceRefusal } from "./seedance";
import { appendFalSpend, FalPausedError, falSpentUsd } from "./spend";

const png = (tag: string) => Buffer.from(tag);
const input = (over: Partial<GenInput> = {}): GenInput => ({ nodeType: "shot_video", prompt: "she turns and smiles", seed: 1, width: 1280, height: 720, durationSec: 5, refImages: [png("keyframe")], params: {}, ...over });

/** A fake fal queue: records the submitted body, answers with a request id. */
function fakeFal(reply: { status?: number; detail?: string } = {}) {
  const sent: { url: string; body: Record<string, unknown> }[] = [];
  const fetchFn = (async (url: string, init?: RequestInit) => {
    sent.push({ url, body: JSON.parse(String(init?.body ?? "{}")) });
    const status = reply.status ?? 200;
    return new Response(JSON.stringify(status === 200 ? { request_id: "req-1" } : { detail: reply.detail }), { status });
  }) as unknown as typeof fetch;
  return { sent, auth: { key: "test-key", fetchFn } };
}

describe("SeedanceAdapter", () => {
  it("image-to-video sends the keyframe as the first frame", async () => {
    const fal = fakeFal();
    const a = new SeedanceAdapter("bytedance/seedance-2.0/image-to-video", "720p", fal.auth);
    const { providerJobId } = await a.submit(input());
    expect(providerJobId).toBe("req-1@bytedance/seedance-2.0/image-to-video");
    expect(fal.sent[0]!.body.image_url).toBe(`data:image/png;base64,${png("keyframe").toString("base64")}`);
    expect(fal.sent[0]!.body.image_urls).toBeUndefined();
    expect(fal.sent[0]!.body.prompt).toBe("she turns and smiles");
  });

  it("reference-to-video sends every reference, keyframe last, and names them in the prompt", async () => {
    const fal = fakeFal();
    const a = new SeedanceAdapter(SEEDANCE_REFERENCE_MODEL, "720p", fal.auth);
    expect(a.capabilities.imageRefs).toBe(9);
    await a.submit(input({ refImages: [png("face"), png("product"), png("keyframe")] }));
    const body = fal.sent[0]!.body;
    expect((body.image_urls as string[]).length).toBe(3);
    expect((body.image_urls as string[])[2]).toContain(png("keyframe").toString("base64"));
    expect(body.prompt).toMatch(/@Image1 to @Image2 show the people/);
    expect(body.prompt).toMatch(/@Image3 is this shot's planned first frame/);
    expect(body.prompt).toMatch(/she turns and smiles$/);
    expect(body.return_last_frame).toBe(true);
    expect(body.image_url).toBeUndefined();
  });

  it("caps references at 12 files in all, keeping the keyframe (last)", async () => {
    const fal = fakeFal();
    const a = new SeedanceAdapter(SEEDANCE_REFERENCE_MODEL, "720p", fal.auth);
    const refs = Array.from({ length: 11 }, (_, i) => png(`ref${i}`));
    await a.submit(input({ refImages: [...refs, png("keyframe")], params: { refVideoUrls: ["https://x/a.mp4"], refAudioUrls: ["https://x/a.mp3", "https://x/b.mp3"], refVideoSec: 6 } }));
    const body = fal.sent[0]!.body;
    expect((body.image_urls as string[]).length).toBe(9); // 12 - 1 video - 2 audio
    expect((body.image_urls as string[]).at(-1)).toContain(png("keyframe").toString("base64"));
    expect(body.video_urls).toEqual(["https://x/a.mp4"]);
    expect(body.prompt).toMatch(/@Video1: follow the motion/);
    expect(body.prompt).toMatch(/@Audio1 to @Audio2: use this voice/);
  });

  it("prices reference video seconds (input + output, lower rate)", () => {
    const a = new SeedanceAdapter(SEEDANCE_REFERENCE_MODEL, "720p", fakeFal().auth);
    const plain = a.estimateUsd(input());
    const withVideo = a.estimateUsd(input({ params: { refVideoUrls: ["https://x/a.mp4"], refVideoSec: 5 } }));
    expect(plain).toBeCloseTo(seedanceUsd(SEEDANCE_REFERENCE_MODEL, 1280, 720, 5), 6);
    expect(withVideo).toBeCloseTo(seedanceUsd(SEEDANCE_REFERENCE_MODEL, 1280, 720, 10) * (0.0086016 / 0.014), 4);
  });

  it("GAPS #1: prices the PLANNED reference seconds (params.refMedia) before the upload, and never on image-to-video", () => {
    const a = new SeedanceAdapter(SEEDANCE_REFERENCE_MODEL, "720p", fakeFal().auth);
    const refMedia = { videos: [{ assetId: "v1", role: "motion", inSec: 1, outSec: 6 }] };
    expect(a.estimateUsd(input({ params: { refMedia } }))).toBeCloseTo(a.estimateUsd(input({ params: { refVideoUrls: ["https://x/a.mp4"], refVideoSec: 5 } })), 6);
    expect(a.actualUsd("r@" + SEEDANCE_REFERENCE_MODEL, { width: 1280, height: 720, seconds: 5 }, { refMedia })).toBeCloseTo(seedanceUsd(SEEDANCE_REFERENCE_MODEL, 1280, 720, 5, { inputVideoSec: 5 }), 6);
    const i2v = new SeedanceAdapter("bytedance/seedance-2.0/image-to-video", "720p", fakeFal().auth);
    expect(i2v.estimateUsd(input({ params: { refMedia } }))).toBeCloseTo(i2v.estimateUsd(input()), 6);
  });

  it("GAPS #1: the stored request names reference files by count only (no links)", () => {
    const a = new SeedanceAdapter(SEEDANCE_REFERENCE_MODEL, "720p", fakeFal().auth);
    const d = a.describeRequest(input({ params: { refVideoUrls: ["https://v3.fal.media/files/a.mp4"], refAudioUrls: ["https://v3.fal.media/files/a.wav"], refVideoSec: 4, speech: { assetId: "a" } } }));
    expect(JSON.stringify(d)).not.toContain("fal.media");
    expect(d).toMatchObject({ referenceVideos: 1, referenceAudios: 1 });
    expect(d.prompt).toMatch(/@Audio1: the line the person speaks in this shot/);
  });

  it("GAPS #2: image-to-video asks for the last frame only when told to; the result's last_frame comes back", async () => {
    const fal = fakeFal();
    const a = new SeedanceAdapter("bytedance/seedance-2.0/image-to-video", "720p", fal.auth);
    expect(a.describeRequest(input()).return_last_frame).toBeUndefined();
    await a.submit(input({ params: { returnLastFrame: true } }));
    expect(fal.sent[0]!.body.return_last_frame).toBe(true);
    const done = (async (url: string) => new Response(JSON.stringify(url.endsWith("/status") ? { status: "COMPLETED" } : { video: { url: "https://v3.fal.media/c.mp4" }, last_frame: { url: "https://v3.fal.media/c.png" } }), { status: 200 })) as unknown as typeof fetch;
    const b = new SeedanceAdapter("bytedance/seedance-2.0/image-to-video", "720p", { key: "k", fetchFn: done });
    expect(await b.getStatus("req-1@bytedance/seedance-2.0/image-to-video")).toEqual({ state: "succeeded", outputUrl: "https://v3.fal.media/c.mp4", lastFrameUrl: "https://v3.fal.media/c.png" });
  });

  it("GAPS #2: a chained previous last frame is named in the reference legend, keyframe still last", async () => {
    const fal = fakeFal();
    const a = new SeedanceAdapter(SEEDANCE_REFERENCE_MODEL, "720p", fal.auth);
    await a.submit(input({ refImages: [png("face"), png("prev-last"), png("keyframe")], params: { chainedFrame: true } }));
    const body = fal.sent[0]!.body;
    expect(body.prompt).toMatch(/@Image1 shows the people/);
    expect(body.prompt).toMatch(/@Image2 is the last instant of the previous shot/);
    expect(body.prompt).toMatch(/@Image3 is this shot's planned first frame/);
  });

  it("refuses to submit past the fal cap (no request sent)", async () => {
    const fal = fakeFal();
    const a = new SeedanceAdapter("bytedance/seedance-2.0/image-to-video", "720p", fal.auth, { capUsd: 2, spentUsd: () => 1 });
    await expect(a.submit(input())).rejects.toBeInstanceOf(FalPausedError);
    expect(fal.sent).toHaveLength(0);
  });

  it("turns a content-policy rejection into a clear permanent error", async () => {
    const fal = fakeFal({ status: 422, detail: "content_policy_violation: real human face detected" });
    const a = new SeedanceAdapter("bytedance/seedance-2.0/image-to-video", "720p", fal.auth);
    const err = await a.submit(input()).catch((e) => e as Error);
    expect(err).toBeInstanceOf(PermanentError);
    expect(err.message).toMatch(/^Seedance refused this shot/);
    expect(seedanceRefusal("HTTP 500")).toBeUndefined();
  });
});

describe("fal spend ledger", () => {
  it("sums only the fal lines", () => {
    const file = join(mkdtempSync(join(tmpdir(), "fal-")), "ledger.jsonl");
    expect(falSpentUsd(file)).toBe(0);
    appendFalSpend(file, { item: "clip a", costUsd: 1.5 });
    appendFalSpend(file, { item: "clip b", costUsd: 0.25 });
    appendFileSync(file, JSON.stringify({ app: "vertex", jobUsd: 9 }) + "\n");
    expect(falSpentUsd(file)).toBe(1.75);
  });
});

describe("registry: Seedance", () => {
  const paid = (key: string) => ({ fal: { key }, draftModel: "bytedance/seedance-2.0/fast/image-to-video", finalModel: "bytedance/seedance-2.0/image-to-video", openai: { apiKey: "", model: "gpt-image-2", quality: "medium" as const } });
  it("is registered in free mode once FAL_KEY is set (no gpt-image)", () => {
    const r = new ProviderRegistry("free", { paid: paid("k") });
    expect(r.has("fal:bytedance/seedance-2.0/image-to-video")).toBe(true);
    expect(r.has(`fal:${SEEDANCE_REFERENCE_MODEL}`)).toBe(true);
    expect(r.has("fal:bytedance/seedance-2.0/fast/image-to-video")).toBe(true);
    expect(r.has("openai:gpt-image-2")).toBe(false);
  });
  it("is not registered without a key, or in mock mode", () => {
    expect(new ProviderRegistry("free", { paid: paid("") }).has("fal:bytedance/seedance-2.0/image-to-video")).toBe(false);
    expect(new ProviderRegistry("mock", { paid: paid("k") }).has("fal:bytedance/seedance-2.0/image-to-video")).toBe(false);
  });
});
