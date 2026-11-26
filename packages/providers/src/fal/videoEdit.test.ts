import { describe, expect, it } from "vitest";
import { PERFORMANCE_MODEL, WORLD_EDIT_MODEL } from "@frameloop/shared";
import { PermanentError } from "../types";
import { FalKlingMotionControl, FalKlingVideoEdit } from "./videoEdit";
import { FalPausedError } from "./spend";

/** A fake fal: CDN upload (initiate + PUT), queue submit / status / result, and the output download. */
function fakeFal(opts: { submitStatus?: number; submitDetail?: string } = {}) {
  const sent: { url: string; method: string; body: unknown; headers?: Record<string, string> }[] = [];
  let uploads = 0;
  const fetchFn = (async (url: string, init?: RequestInit) => {
    const raw = init?.body;
    sent.push({ url, method: init?.method ?? "GET", body: typeof raw === "string" ? JSON.parse(raw) : raw, headers: init?.headers as Record<string, string> | undefined });
    if (url.includes("/storage/upload/initiate")) { uploads++; return new Response(JSON.stringify({ upload_url: `https://up.example/${uploads}?sig=1`, file_url: `https://v3.fal.media/files/f${uploads}` }), { status: 200 }); }
    if (init?.method === "PUT") return new Response("", { status: 200 });
    if (url.startsWith("https://queue.fal.run/") && init?.method === "POST") {
      const status = opts.submitStatus ?? 200;
      return new Response(JSON.stringify(status === 200 ? { request_id: "ve-1" } : { detail: opts.submitDetail }), { status });
    }
    if (url.endsWith("/status")) return new Response(JSON.stringify({ status: "COMPLETED" }), { status: 200 });
    if (url.includes("/requests/ve-1")) return new Response(JSON.stringify({ video: { url: "https://v3.fal.media/files/out.mp4" } }), { status: 200 });
    if (url === "https://v3.fal.media/files/out.mp4") return new Response(Buffer.from("edited-mp4"), { status: 200 });
    return new Response("{}", { status: 404 });
  }) as unknown as typeof fetch;
  return { sent, auth: { key: "test-key", fetchFn } };
}
const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(32)]);
const submitOf = (fal: ReturnType<typeof fakeFal>, model: string) => fal.sent.find((s) => s.url === `https://queue.fal.run/${model}`);

describe("FalKlingVideoEdit (gap #19, Kling O1 Edit)", () => {
  it("uploads the source + the place image and sends {prompt, video_url, image_urls, keep_audio:false}; $0.168/s", async () => {
    const fal = fakeFal();
    const r = await new FalKlingVideoEdit(fal.auth, undefined, { sleepMs: 0 }).edit({ video: Buffer.from("src"), videoSec: 5, prompt: "Keep the person. Change the place to @Image1.", refImages: [png] });
    expect(r.video.toString()).toBe("edited-mp4");
    expect(r.costUsd).toBeCloseTo(0.84, 4);
    expect(r.providerJobId).toBe(`ve-1@${WORLD_EDIT_MODEL}`);
    expect(submitOf(fal, WORLD_EDIT_MODEL)!.body).toEqual({ prompt: "Keep the person. Change the place to @Image1.", video_url: "https://v3.fal.media/files/f1", image_urls: ["https://v3.fal.media/files/f2"], keep_audio: false });
    expect(fal.sent.filter((s) => s.url.includes("/storage/upload/initiate")).map((s) => (s.body as { content_type: string }).content_type)).toEqual(["video/mp4", "image/png"]);
    // the safety checker is never switched off
    expect(JSON.stringify(submitOf(fal, WORLD_EDIT_MODEL)!.body)).not.toMatch(/enable_safety_checker/);
  });
  it("no image -> no image_urls; images past fal's 4 are not sent", async () => {
    const fal = fakeFal();
    await new FalKlingVideoEdit(fal.auth, undefined, { sleepMs: 0 }).edit({ video: Buffer.from("src"), videoSec: 4, prompt: "p" });
    expect(submitOf(fal, WORLD_EDIT_MODEL)!.body).not.toHaveProperty("image_urls");
    const fal2 = fakeFal();
    await new FalKlingVideoEdit(fal2.auth, undefined, { sleepMs: 0 }).edit({ video: Buffer.from("src"), videoSec: 4, prompt: "p", refImages: [png, png, png, png, png, png] });
    expect((submitOf(fal2, WORLD_EDIT_MODEL)!.body as { image_urls: string[] }).image_urls).toHaveLength(4);
  });
  it("refuses a source outside 3-10.05 s before any upload", async () => {
    const fal = fakeFal();
    const ed = new FalKlingVideoEdit(fal.auth, undefined, { sleepMs: 0 });
    await expect(ed.edit({ video: Buffer.from("x"), videoSec: 2.5, prompt: "p" })).rejects.toBeInstanceOf(PermanentError);
    await expect(ed.edit({ video: Buffer.from("x"), videoSec: 11, prompt: "p" })).rejects.toThrow(/outside fal's 3-10.05 s/);
    expect(fal.sent).toHaveLength(0);
  });
  it("stops at the fal cap (FAL_MAX_USD) before uploading anything", async () => {
    const fal = fakeFal();
    await expect(new FalKlingVideoEdit(fal.auth, { capUsd: 1, spentUsd: () => 0.5 }, { sleepMs: 0 }).edit({ video: Buffer.from("x"), videoSec: 5, prompt: "p" })).rejects.toBeInstanceOf(FalPausedError);
    expect(fal.sent).toHaveLength(0);
  });
  it("a content refusal is a clear permanent error", async () => {
    const fal = fakeFal({ submitStatus: 422, submitDetail: "content_policy_violation: flagged" });
    const err = await new FalKlingVideoEdit(fal.auth, undefined, { sleepMs: 0 }).edit({ video: Buffer.from("x"), videoSec: 5, prompt: "p" }).catch((e) => e as Error);
    expect(err).toBeInstanceOf(PermanentError);
  });
  it("the standard tier is a model id away ($0.168/s priced the same: our price table is the pro page's)", () => {
    expect(new FalKlingVideoEdit(fakeFal().auth, undefined, {}, "fal-ai/kling-video/o1/standard/video-to-video/edit").id).toBe("fal:fal-ai/kling-video/o1/standard/video-to-video/edit");
  });
});

describe("FalKlingMotionControl (gap #20, Kling 3 Motion Control)", () => {
  it("uploads keyframe + performance and sends character_orientation image, no sound back; $0.126/s", async () => {
    const fal = fakeFal();
    const r = await new FalKlingMotionControl(fal.auth, undefined, { sleepMs: 0 }).transfer({ image: png, performance: Buffer.from("perf"), performanceSec: 5, prompt: "The person performs." });
    expect(r.video.toString()).toBe("edited-mp4");
    expect(r.costUsd).toBeCloseTo(0.63, 4);
    expect(submitOf(fal, PERFORMANCE_MODEL)!.body).toEqual({ image_url: "https://v3.fal.media/files/f1", video_url: "https://v3.fal.media/files/f2", character_orientation: "image", keep_original_sound: false, prompt: "The person performs." });
  });
  it("refuses a performance over 10 s (image orientation) before any upload, and stops at the fal cap", async () => {
    const fal = fakeFal();
    const mc = new FalKlingMotionControl(fal.auth, { capUsd: 0.5, spentUsd: () => 0 }, { sleepMs: 0 });
    await expect(mc.transfer({ image: png, performance: Buffer.from("p"), performanceSec: 11 })).rejects.toThrow(/outside 2-10 s/);
    await expect(mc.transfer({ image: png, performance: Buffer.from("p"), performanceSec: 5 })).rejects.toBeInstanceOf(FalPausedError);
    expect(fal.sent).toHaveLength(0);
  });
});
