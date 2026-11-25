import { describe, expect, it } from "vitest";
import { PermanentError } from "../types";
import { KLING_LIPSYNC_MODEL, KlingLipSync, SYNC_LIPSYNC_MODEL, SyncLipSync } from "./lipsync";
import { FalPausedError } from "./spend";

/** A fake fal: CDN upload (initiate + PUT), queue submit / status / result, and the output download. */
function fakeFal(opts: { submitStatus?: number; submitDetail?: string; statusError?: string } = {}) {
  const sent: { url: string; method: string; body: unknown }[] = [];
  let uploads = 0;
  const fetchFn = (async (url: string, init?: RequestInit) => {
    const raw = init?.body;
    sent.push({ url, method: init?.method ?? "GET", body: typeof raw === "string" ? JSON.parse(raw) : raw });
    if (url.includes("/storage/upload/initiate")) { uploads++; return new Response(JSON.stringify({ upload_url: `https://up.example/${uploads}?sig=1`, file_url: `https://v3.fal.media/files/f${uploads}` }), { status: 200 }); }
    if (init?.method === "PUT") return new Response("", { status: 200 });
    if (url.startsWith("https://queue.fal.run/") && init?.method === "POST") {
      const status = opts.submitStatus ?? 200;
      return new Response(JSON.stringify(status === 200 ? { request_id: "ls-1" } : { detail: opts.submitDetail }), { status });
    }
    if (url.endsWith("/status")) return new Response(JSON.stringify({ status: "COMPLETED", ...(opts.statusError ? { error: opts.statusError } : {}) }), { status: 200 });
    if (url.includes("/requests/ls-1")) return new Response(JSON.stringify({ video: { url: "https://v3.fal.media/files/out.mp4" } }), { status: 200 });
    if (url === "https://v3.fal.media/files/out.mp4") return new Response(Buffer.from("synced-mp4"), { status: 200 });
    return new Response("{}", { status: 404 });
  }) as unknown as typeof fetch;
  return { sent, auth: { key: "test-key", fetchFn } };
}

const input = { video: Buffer.from("clip"), audio: Buffer.from("wav"), call: { videoSec: 5, audioSec: 5 } };

describe("KlingLipSync (fal-ai/kling-video/lipsync/audio-to-video)", () => {
  it("uploads clip + voice, sends {video_url, audio_url}, returns the synced clip at $0.07 for 5 s", async () => {
    const fal = fakeFal();
    const r = await new KlingLipSync(fal.auth, undefined, { sleepMs: 0 }).sync(input);
    expect(r.video.toString()).toBe("synced-mp4");
    expect(r.costUsd).toBeCloseTo(0.07, 4);
    expect(r.providerJobId).toBe(`ls-1@${KLING_LIPSYNC_MODEL}`);
    const submit = fal.sent.find((s) => s.url === `https://queue.fal.run/${KLING_LIPSYNC_MODEL}`)!;
    expect(submit.body).toEqual({ video_url: "https://v3.fal.media/files/f1", audio_url: "https://v3.fal.media/files/f2" });
    expect(fal.sent.filter((s) => s.url.includes("/storage/upload/initiate")).map((s) => (s.body as { content_type: string }).content_type)).toEqual(["video/mp4", "audio/wav"]);
  });
  it("bills a 7 s clip as two 5 s blocks", () => {
    expect(new KlingLipSync(fakeFal().auth).usd(7)).toBeCloseTo(0.14, 4);
  });
  it("stops at the fal cap before uploading anything", async () => {
    const fal = fakeFal();
    await expect(new KlingLipSync(fal.auth, { capUsd: 1, spentUsd: () => 0.95 }, { sleepMs: 0 }).sync(input)).rejects.toBeInstanceOf(FalPausedError);
    expect(fal.sent).toHaveLength(0);
  });
  it("a content refusal is a clear permanent error", async () => {
    const fal = fakeFal({ submitStatus: 422, submitDetail: "content_policy_violation: face detected" });
    const err = await new KlingLipSync(fal.auth, undefined, { sleepMs: 0 }).sync(input).catch((e) => e as Error);
    expect(err).toBeInstanceOf(PermanentError);
    expect(err.message).toMatch(/refused this lip sync/);
  });
  it("a provider error on the finished job fails the call (the caller keeps the unsynced clip)", async () => {
    const fal = fakeFal({ statusError: "audio too long" });
    await expect(new KlingLipSync(fal.auth, undefined, { sleepMs: 0 }).sync(input)).rejects.toThrow(/audio too long/);
  });
});

describe("SyncLipSync (fal-ai/sync-lipsync/v2)", () => {
  it("sends model + sync_mode, $3 a minute", async () => {
    const fal = fakeFal();
    const r = await new SyncLipSync(fal.auth, undefined, { sleepMs: 0 }).sync({ ...input, call: { videoSec: 12, audioSec: 12 } });
    expect(r.costUsd).toBeCloseTo(0.6, 4);
    const submit = fal.sent.find((s) => s.url === `https://queue.fal.run/${SYNC_LIPSYNC_MODEL}`)!;
    expect(submit.body).toEqual({ video_url: "https://v3.fal.media/files/f1", audio_url: "https://v3.fal.media/files/f2", model: "lipsync-2", sync_mode: "cut_off" });
  });
  it("speaking shots: Seedance's own audio is off (the user's voice is lip-synced in)", async () => {
    const { SeedanceAdapter } = await import("./seedance");
    const a = new SeedanceAdapter("bytedance/seedance-2.0/image-to-video", "720p", fakeFal().auth);
    const base = { nodeType: "shot_video" as const, prompt: "p", seed: 1, width: 1280, height: 720, durationSec: 5, refImages: [Buffer.from("k")] };
    expect(a.describeRequest({ ...base, params: {} }).generate_audio).toBe(true);
    expect(a.describeRequest({ ...base, params: { speech: { assetId: "a", inSec: 0, outSec: 3 } } }).generate_audio).toBe(false);
  });
  it("the pro variant", async () => {
    const fal = fakeFal();
    await new SyncLipSync(fal.auth, undefined, { sleepMs: 0 }, "lipsync-2-pro").sync({ ...input, mismatch: "loop" });
    const submit = fal.sent.find((s) => s.url === `https://queue.fal.run/${SYNC_LIPSYNC_MODEL}`)!;
    expect(submit.body).toMatchObject({ model: "lipsync-2-pro", sync_mode: "loop" });
  });
});
