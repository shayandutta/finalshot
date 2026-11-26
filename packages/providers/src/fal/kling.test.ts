import { describe, expect, it } from "vitest";
import { ProviderRegistry } from "../registry";
import type { GenInput } from "../types";
import { KlingAdapter, klingSeconds, klingUsd } from "./kling";
import { FAL_MIX_ID, FalMixAdapter, mixReferenceShot, premiumShot } from "./mix";
import { seedanceUsd } from "@frameloop/shared";
import { falUpload } from "./storage";
import { FalPausedError } from "./spend";

const input = (over: Partial<GenInput> = {}): GenInput => ({ nodeType: "shot_video", prompt: "she walks to the window", seed: 1, width: 1280, height: 720, durationSec: 4, refImages: [Buffer.from("keyframe")], params: {}, ...over });

function fakeFal() {
  const sent: { url: string; method: string; body: unknown; headers: Record<string, string> }[] = [];
  const fetchFn = (async (url: string, init?: RequestInit) => {
    const raw = init?.body;
    sent.push({ url, method: init?.method ?? "GET", body: typeof raw === "string" ? JSON.parse(raw) : raw, headers: (init?.headers ?? {}) as Record<string, string> });
    if (url.includes("/storage/upload/initiate")) return new Response(JSON.stringify({ upload_url: "https://up.example/signed?x=1", file_url: "https://v3.fal.media/files/a.zip" }), { status: 200 });
    if (init?.method === "PUT") return new Response("", { status: 200 });
    return new Response(JSON.stringify({ request_id: "req-9" }), { status: 200 });
  }) as unknown as typeof fetch;
  return { sent, auth: { key: "test-key", fetchFn } };
}

describe("Kling on fal", () => {
  it("bills the shortest allowed duration that covers the shot", () => {
    expect(klingSeconds("fal-ai/kling-video/v3/pro/image-to-video", 2)).toBe(3);
    expect(klingSeconds("fal-ai/kling-video/v3/pro/image-to-video", 4.4)).toBe(4);
    expect(klingSeconds("fal-ai/kling-video/v2.6/pro/image-to-video", 4)).toBe(5);
    expect(klingSeconds("fal-ai/kling-video/v2.6/pro/image-to-video", 7)).toBe(10);
    expect(klingUsd("fal-ai/kling-video/v3/pro/image-to-video", 4)).toBeCloseTo(0.448, 4);
    expect(klingUsd("fal-ai/kling-video/v2.6/pro/image-to-video", 5)).toBeCloseTo(0.35, 4);
  });

  it("sends the keyframe as start_image_url, audio off, duration as a string", async () => {
    const fal = fakeFal();
    const a = new KlingAdapter("fal-ai/kling-video/v3/pro/image-to-video", fal.auth);
    const { providerJobId } = await a.submit(input({ refImages: [Buffer.from("ref"), Buffer.from("keyframe")] }));
    expect(providerJobId).toBe("req-9@fal-ai/kling-video/v3/pro/image-to-video");
    const body = fal.sent[0]!.body as Record<string, unknown>;
    expect(body.start_image_url).toBe(`data:image/png;base64,${Buffer.from("keyframe").toString("base64")}`);
    expect(body.generate_audio).toBe(false);
    expect(body.duration).toBe("4");
    expect(a.actualUsd(providerJobId, { seconds: 4.04 })).toBeCloseTo(0.448, 4);
  });

  it("stops at the fal cap before sending", async () => {
    const fal = fakeFal();
    const a = new KlingAdapter("fal-ai/kling-video/v3/pro/image-to-video", fal.auth, { capUsd: 1, spentUsd: () => 0.9 });
    await expect(a.submit(input())).rejects.toBeInstanceOf(FalPausedError);
    expect(fal.sent).toHaveLength(0);
  });
});

describe("best value route (fal:mix)", () => {
  it("puts the hero and real hits on the premium model, everything else (speed alone too) on Kling", () => {
    expect(premiumShot({ spec: { hero: true } })).toBe(true);
    expect(premiumShot({ spec: { contact: { what: "fist meets pad" } } })).toBe(true);
    expect(premiumShot({ spec: { beat: "impact" } })).toBe(true);
    expect(premiumShot({ spec: { intensity: "fast" } })).toBe(false);
    expect(premiumShot({})).toBe(false);
    // Leftovers L1 (Shayan 2026-11-26): a planned impossible element goes to Seedance too
    expect(premiumShot({ spec: { surreal: [{ element: "a whale", behaviour: "floats over the street" }] } })).toBe(true);
    expect(premiumShot({ spec: { surreal: [] } })).toBe(false);
  });

  it("routes submit, status and cost to the model that made the clip", async () => {
    const r = new ProviderRegistry("free", { paid: { fal: fakeFal().auth, draftModel: "bytedance/seedance-2.0/fast/image-to-video", finalModel: "bytedance/seedance-2.0/image-to-video", openai: { apiKey: "", model: "gpt-image-2", quality: "medium" } } });
    const mix = r.get(FAL_MIX_ID) as FalMixAdapter;
    expect(mix.pick(input({ params: { spec: { hero: true } } })).id).toBe("fal:bytedance/seedance-2.0/image-to-video");
    expect(mix.pick(input()).id).toBe("fal:fal-ai/kling-video/v3/pro/image-to-video");
    // a 5 s hero on Seedance 720p ~ $1.51; a 4 s value shot on Kling 3 = $0.448
    expect(mix.estimateUsd(input({ durationSec: 5, params: { spec: { hero: true } } }))).toBeCloseTo(1.512, 2);
    expect(mix.estimateUsd(input())).toBeCloseTo(0.448, 4);
    expect(mix.actualUsd("r@fal-ai/kling-video/v3/pro/image-to-video", { width: 1280, height: 720, seconds: 4 }, {})).toBeCloseTo(0.448, 4);
    expect(mix.actualUsd("r@bytedance/seedance-2.0/image-to-video", { width: 1280, height: 720, seconds: 5 }, {})).toBeCloseTo(1.512, 2);
    expect(mix.describeRequest(input({ params: { spec: { hero: true } } })).route).toMatch(/premium/);
    expect(mix.pick(input({ params: { spec: { surreal: [{ element: "a whale", behaviour: "floats" }] } } })).id).toBe("fal:bytedance/seedance-2.0/image-to-video");
  });

  it("Leftovers L1: a premium shot with the user's motion reference video goes to reference-to-video; other premium shots stay image-to-video", () => {
    const r = new ProviderRegistry("free", { paid: { fal: fakeFal().auth, draftModel: "bytedance/seedance-2.0/fast/image-to-video", finalModel: "bytedance/seedance-2.0/image-to-video", openai: { apiKey: "", model: "gpt-image-2", quality: "medium" } } });
    const mix = r.get(FAL_MIX_ID) as FalMixAdapter;
    const refMedia = { videos: [{ assetId: "v1", role: "motion", inSec: 0, outSec: 3 }] };
    const hero = input({ durationSec: 5, params: { spec: { hero: true }, refMedia } });
    expect(mixReferenceShot(hero.params)).toBe(true);
    expect(mix.route(hero)).toBe("premium reference");
    expect(mix.pick(hero).id).toBe("fal:bytedance/seedance-2.0/reference-to-video");
    expect(mix.describeRequest(hero).route).toMatch(/reference-to-video.*@Video1.*last reference image/);
    // the estimate bills the 3 planned reference seconds; a hero without a video (audio only, or none) stays image-to-video
    expect(mix.estimateUsd(hero)).toBeCloseTo(seedanceUsd("bytedance/seedance-2.0/reference-to-video", 1280, 720, 5, { inputVideoSec: 3 }), 4);
    expect(mix.pick(input({ params: { spec: { hero: true }, refMedia: { audios: [{ assetId: "a1", inSec: 0, outSec: 2 }] } } })).id).toBe("fal:bytedance/seedance-2.0/image-to-video");
    expect(mix.pick(input({ params: { spec: { hero: true } } })).id).toBe("fal:bytedance/seedance-2.0/image-to-video");
    // a value shot never goes there (Kling takes no reference video)
    expect(mix.pick(input({ params: { refMedia } })).id).toBe("fal:fal-ai/kling-video/v3/pro/image-to-video");
    // status and cost reach the reference adapter by the provider job id
    expect(mix.actualUsd("r@bytedance/seedance-2.0/reference-to-video", { width: 1280, height: 720, seconds: 5 }, { refVideoUrls: ["u"], refVideoSec: 3 })).toBeCloseTo(seedanceUsd("bytedance/seedance-2.0/reference-to-video", 1280, 720, 5, { inputVideoSec: 3 }), 4);
  });
});

describe("fal upload", () => {
  it("initiates with the key, PUTs the bytes without it, returns the public URL", async () => {
    const fal = fakeFal();
    const url = await falUpload(fal.auth, Buffer.from("zipbytes"), "application/zip", "faces.zip");
    expect(url).toBe("https://v3.fal.media/files/a.zip");
    expect(fal.sent[0]!.url).toBe("https://rest.fal.ai/storage/upload/initiate?storage_type=fal-cdn-v3");
    expect(fal.sent[0]!.headers.Authorization).toBe("Key test-key");
    expect(fal.sent[0]!.body).toEqual({ content_type: "application/zip", file_name: "faces.zip" });
    expect(fal.sent[1]!.method).toBe("PUT");
    expect(fal.sent[1]!.url).toBe("https://up.example/signed?x=1");
    expect(fal.sent[1]!.headers.Authorization).toBeUndefined();
  });
});
