import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { FalKlingMotionControl, FalKlingVideoEdit } from "@frameloop/providers";
import { PERFORMANCE_MODEL, WORLD_EDIT_MODEL } from "@frameloop/shared";
import { probeVideo } from "../media/frames";

vi.mock("./finalize", () => ({ completeJob: vi.fn(async () => undefined) }));
vi.mock("./lipSyncStep", () => ({ lipSyncClip: vi.fn(async (_d: unknown, _j: unknown, clip: Buffer) => ({ bytes: Buffer.concat([clip, Buffer.from("+synced")]), costUsd: 0.07, record: { synced: true, reason: "Kling lipsync" } })) }));
const { altClip, clampFps, editSize, keepAltClip } = await import("./videoEditStep");
const { completeJob } = await import("./finalize");
const { lipSyncClip } = await import("./lipSyncStep");

const OWNER = "u1";
let realVideo: Buffer;
const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(32)]);

beforeAll(() => {
  // a 20 s 640x360 30 fps test pattern (no person: fictional / no likeness), the "user's real video"
  const dir = mkdtempSync(join(tmpdir(), "fl-vedit-"));
  const f = join(dir, "real.mp4");
  execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "testsrc=size=640x360:rate=30", "-f", "lavfi", "-i", "sine=frequency=440", "-t", "20", "-pix_fmt", "yuv420p", "-c:v", "libx264", "-preset", "ultrafast", "-shortest", f]);
  realVideo = readFileSync(f);
});

/** A fake fal: CDN upload (initiate + PUT, bodies kept), queue submit / status / result, the output download. */
function fakeFal(opts: { submitStatus?: number; submitDetail?: string } = {}) {
  const sent: { url: string; method: string; body: unknown }[] = [];
  const puts: Buffer[] = [];
  const types: string[] = [];
  let uploads = 0;
  const fetchFn = (async (url: string, init?: RequestInit) => {
    const raw = init?.body;
    sent.push({ url, method: init?.method ?? "GET", body: typeof raw === "string" ? JSON.parse(raw) : undefined });
    if (url.includes("/storage/upload/initiate")) { uploads++; types.push((JSON.parse(raw as string) as { content_type: string }).content_type); return new Response(JSON.stringify({ upload_url: `https://up.example/${uploads}?sig=1`, file_url: `https://v3.fal.media/files/f${uploads}` }), { status: 200 }); }
    if (init?.method === "PUT") { puts.push(Buffer.from(raw as Uint8Array)); return new Response("", { status: 200 }); }
    if (url.startsWith("https://queue.fal.run/") && init?.method === "POST") {
      const status = opts.submitStatus ?? 200;
      return new Response(JSON.stringify(status === 200 ? { request_id: "r1" } : { detail: opts.submitDetail }), { status });
    }
    if (url.endsWith("/status")) return new Response(JSON.stringify({ status: "COMPLETED" }), { status: 200 });
    if (url.includes("/requests/r1")) return new Response(JSON.stringify({ video: { url: "https://v3.fal.media/files/out.mp4" } }), { status: 200 });
    if (url === "https://v3.fal.media/files/out.mp4") return new Response(Buffer.from("made-mp4"), { status: 200 });
    return new Response("{}", { status: 404 });
  }) as unknown as typeof fetch;
  const submit = (model: string) => sent.find((s) => s.url === `https://queue.fal.run/${model}`)?.body as Record<string, unknown> | undefined;
  return { sent, puts, types, submit, auth: { key: "test-key", fetchFn } };
}

type Asset = { id: string; userId: string; storageKey: string; status: string; consentAt: Date | null };
/** In-memory prisma (the calls the step makes) + storage. */
function world(opts: { assets?: Asset[]; plate?: boolean; videoEdit?: FalKlingVideoEdit; performance?: FalKlingMotionControl } = {}) {
  const assets = opts.assets ?? [{ id: "vid1", userId: OWNER, storageKey: "uploads/vid1.mp4", status: "ready", consentAt: new Date("2026-11-20") }];
  const files = new Map<string, Buffer>([["uploads/vid1.mp4", realVideo], ["out/kf1.png", Buffer.from("keyframe-png")], ["out/plate.png", Buffer.concat([png, Buffer.from("plate")])]]);
  const prisma = {
    project: { findUnique: vi.fn(async () => ({ userId: OWNER })) },
    userAsset: { findUnique: vi.fn(async ({ where }: { where: { id: string } }) => assets.find((a) => a.id === where.id) ?? null) },
    edge: { findMany: vi.fn(async () => (opts.plate === false ? [] : [{ from: { id: "loc2", type: "location_ref", outputKey: "out/plate.png", status: "succeeded" } }])) },
    job: { update: vi.fn(async () => ({})) },
  };
  const storage = { get: vi.fn(async (k: string) => { const b = files.get(k); if (!b) throw new Error(`no key ${k}`); return b; }), put: vi.fn() };
  const logger = { warn: vi.fn(), info: vi.fn() };
  return { deps: { prisma, storage, logger, ...(opts.videoEdit ? { videoEdit: opts.videoEdit } : {}), ...(opts.performance ? { performance: opts.performance } : {}) } as never, prisma };
}

const parents = [{ id: "kf1", type: "shot_keyframe", outputKey: "out/kf1.png" }];
const job = (params: Record<string, unknown>) => ({ id: "j1", projectId: "p1", nodeId: "n1", planKey: "s3", params });
const worldEdit = { assetId: "vid1", assetKey: "uploads/vid1.mp4", inSec: 7, outSec: 12, place: "Shibuya crossing: night, neon" };
const ON = { WORLD_EDIT: "1", PERFORMANCE_TRANSFER: "1" };

describe("world edit (gap #19)", () => {
  it("on: cuts the real segment to fal's window (720p, 30 fps, no sound), sends it + the place plate, records it, one ledger line", async () => {
    const fal = fakeFal();
    const w = world({ videoEdit: new FalKlingVideoEdit(fal.auth, undefined, { sleepMs: 0 }) });
    const ledger = vi.fn();
    const r = await altClip(w.deps, job({ worldEdit }), parents, { env: ON, ledger, room: async () => true });
    expect(r!.bytes!.toString()).toBe("made-mp4");
    expect(r!.costUsd).toBeCloseTo(0.84, 4);
    expect(r!.record).toMatchObject({ route: "world_edit", used: true, provider: `fal:${WORLD_EDIT_MODEL}`, assetId: "vid1", inSec: 7, outSec: 12, sec: 5, refImage: "place_plate", sentSize: { width: 1280, height: 720, fps: 30 }, costUsd: 0.84, providerJobId: `r1@${WORLD_EDIT_MODEL}` });
    // the request: the segment + the plate as @Image1; the prompt keeps the person and names the place
    const body = fal.submit(WORLD_EDIT_MODEL)!;
    expect(body).toMatchObject({ video_url: "https://v3.fal.media/files/f1", image_urls: ["https://v3.fal.media/files/f2"], keep_audio: false });
    expect(String(body.prompt)).toMatch(/same face.*Shibuya crossing: night, neon, looking like the place in @Image1/);
    expect(fal.types).toEqual(["video/mp4", "image/png"]);
    expect(fal.puts[1]!.subarray(-5).toString()).toBe("plate");
    const sent = await probeVideo(fal.puts[0]!);
    expect([sent.width, sent.height, sent.audio]).toEqual([1280, 720, false]);
    expect(sent.duration).toBeGreaterThan(4.8);
    expect(sent.duration).toBeLessThan(5.2);
    // the ledger: one fal line with the source of the price; the record never holds a link
    expect(ledger).toHaveBeenCalledTimes(1);
    expect(ledger.mock.calls[0]![0]).toMatch(/^world edit 5\.0s 1280x720 shot s3 \(j1\)$/);
    expect(ledger.mock.calls[0]![1]).toBeCloseTo(0.84, 4);
    expect(ledger.mock.calls[0]![2]).toMatch(/\$0\.168.*kling-video\/o1\/video-to-video\/edit/);
    expect(JSON.stringify(r!.record)).not.toMatch(/https?:/);
  });
  it("no place plate: the keyframe goes in as @Image1", async () => {
    const fal = fakeFal();
    const w = world({ plate: false, videoEdit: new FalKlingVideoEdit(fal.auth, undefined, { sleepMs: 0 }) });
    const r = await altClip(w.deps, job({ worldEdit }), parents, { env: ON });
    expect(r!.record.refImage).toBe("keyframe");
    expect(fal.puts[1]!.toString()).toBe("keyframe-png");
  });
  const fallsBack = async (name: string, setup: { env?: Record<string, string>; assets?: Asset[]; provider?: boolean; room?: boolean; params?: Record<string, unknown>; submitStatus?: number }, reason: RegExp, called = false) => {
    it(`${name} -> generated instead (recorded, ${called ? "fal refused" : "no fal call"})`, async () => {
      const fal = fakeFal(setup.submitStatus ? { submitStatus: setup.submitStatus, submitDetail: "content_policy_violation" } : {});
      const w = world({ ...(setup.assets ? { assets: setup.assets } : {}), ...(setup.provider === false ? {} : { videoEdit: new FalKlingVideoEdit(fal.auth, undefined, { sleepMs: 0 }) }) });
      const r = await altClip(w.deps, job({ worldEdit: { ...worldEdit, ...(setup.params ?? {}) } }), parents, { env: setup.env ?? ON, room: async () => setup.room ?? true });
      expect(r!.bytes).toBeUndefined();
      expect(r!.costUsd).toBe(0);
      expect(r!.record.used).toBe(false);
      expect(r!.record.reason).toMatch(reason);
      expect(r!.record.reason).toMatch(/generated instead$/);
      expect(fal.sent.some((s) => s.url.startsWith("https://queue.fal.run/"))).toBe(called);
    });
  };
  fallsBack("flag off", { env: {} }, /WORLD_EDIT is off/);
  fallsBack("no provider (FAL_KEY unset)", { provider: false }, /no video-edit provider/);
  fallsBack("no consent on the video", { assets: [{ id: "vid1", userId: OWNER, storageKey: "uploads/vid1.mp4", status: "ready", consentAt: null }] }, /no consent/);
  fallsBack("someone else's upload", { assets: [{ id: "vid1", userId: "u2", storageKey: "uploads/vid1.mp4", status: "ready", consentAt: new Date() }] }, /not this film owner's upload/);
  fallsBack("segment past the video's end", { params: { inSec: 17, outSec: 22 } }, /ends at 20\.0 s/);
  fallsBack("segment under 3 s", { params: { inSec: 7, outSec: 9 } }, /outside the edit model's 3-10.05 s/);
  fallsBack("film budget", { room: false }, /FILM_BUDGET_USD/);
  fallsBack("fal refuses", { submitStatus: 422 }, /world edit failed/, true);
  it("no worldEdit / performance params: nothing to do", async () => {
    expect(await altClip(world().deps, job({ motionPrompt: "x" }), parents, { env: ON })).toBeUndefined();
  });
});

describe("performance transfer (gap #20)", () => {
  const performance = { assetId: "vid1", assetKey: "uploads/vid1.mp4", inSec: 2, outSec: 7, part: "face" };
  it("on: the keyframe + the user's clip go to Kling Motion Control (image orientation); recorded; one ledger line", async () => {
    const fal = fakeFal();
    const w = world({ performance: new FalKlingMotionControl(fal.auth, undefined, { sleepMs: 0 }) });
    const ledger = vi.fn();
    const r = await altClip(w.deps, job({ performance, motionPrompt: "She laughs." }), parents, { env: ON, ledger });
    expect(r!.bytes!.toString()).toBe("made-mp4");
    expect(r!.record).toMatchObject({ route: "performance", used: true, part: "face", sec: 5, provider: `fal:${PERFORMANCE_MODEL}` });
    expect(r!.costUsd).toBeCloseTo(0.63, 4);
    const body = fal.submit(PERFORMANCE_MODEL)!;
    expect(body).toMatchObject({ image_url: "https://v3.fal.media/files/f1", video_url: "https://v3.fal.media/files/f2", character_orientation: "image", keep_original_sound: false });
    expect(String(body.prompt)).toMatch(/facial expressions.*She laughs\.$/);
    expect(fal.puts[0]!.toString()).toBe("keyframe-png");
    expect((await probeVideo(fal.puts[1]!)).audio).toBe(false);
    expect(ledger.mock.calls[0]![0]).toMatch(/^performance transfer 5\.0s shot s3/);
  });
  it("off, no consent or no keyframe: generated instead, no fal call", async () => {
    const fal = fakeFal();
    const mc = new FalKlingMotionControl(fal.auth, undefined, { sleepMs: 0 });
    expect((await altClip(world({ performance: mc }).deps, job({ performance }), parents, { env: {} }))!.record.reason).toMatch(/PERFORMANCE_TRANSFER is off/);
    expect((await altClip(world({ performance: mc, assets: [{ id: "vid1", userId: OWNER, storageKey: "uploads/vid1.mp4", status: "ready", consentAt: null }] }).deps, job({ performance }), parents, { env: ON }))!.record.reason).toMatch(/no consent/);
    expect((await altClip(world({ performance: mc }).deps, job({ performance }), [], { env: ON }))!.record.reason).toMatch(/no approved keyframe/);
    expect(fal.sent).toHaveLength(0);
  });
});

describe("keepAltClip", () => {
  const rec = (route: "world_edit" | "performance") => ({ route, used: true, reason: "x", provider: "fal:m", assetId: "vid1", inSec: 0, outSec: 5, costUsd: 0.84 });
  it("world edit: no lip sync (the real mouth on the real voice); the record + cost land on the job", async () => {
    const w = world();
    vi.mocked(lipSyncClip).mockClear();
    await keepAltClip(w.deps, { ...job({ speech: { assetId: "vid1", inSec: 7, outSec: 12 } }), modelId: "fal:fal-ai/kling-video/v3/pro/image-to-video" }, { bytes: Buffer.from("edited"), costUsd: 0.84, record: rec("world_edit") });
    expect(lipSyncClip).not.toHaveBeenCalled();
    expect(w.prisma.job.update).toHaveBeenCalledWith({ where: { id: "j1" }, data: { request: { modelId: "fal:m", routedFrom: "fal:fal-ai/kling-video/v3/pro/image-to-video", worldEdit: rec("world_edit") } } });
    expect(completeJob).toHaveBeenLastCalledWith(w.deps, "j1", { bytes: Buffer.from("edited"), ext: "mp4", contentType: "video/mp4", costUsd: 0.84 });
  });
  it("performance: a speaking shot is lip-synced like a generated clip (cost added)", async () => {
    const w = world();
    await keepAltClip(w.deps, { ...job({}), modelId: "fal:x" }, { bytes: Buffer.from("perf"), costUsd: 0.63, record: rec("performance") });
    expect(completeJob).toHaveBeenLastCalledWith(w.deps, "j1", { bytes: Buffer.from("perf+synced"), ext: "mp4", contentType: "video/mp4", costUsd: 0.7 });
    expect(vi.mocked(w.prisma.job.update).mock.calls[0]![0]).toMatchObject({ data: { request: { performance: rec("performance"), lipSync: { synced: true } } } });
  });
});

describe("pure helpers", () => {
  it("editSize: short side up to 720, long side down to 2160, aspect kept, even", () => {
    expect(editSize(640, 360, { minSidePx: 720, maxSidePx: 2160 })).toEqual({ width: 1280, height: 720 });
    expect(editSize(1080, 1920, { minSidePx: 720, maxSidePx: 2160 })).toEqual({ width: 1080, height: 1920 });
    expect(editSize(3840, 2160, { minSidePx: 720, maxSidePx: 2160 })).toEqual({ width: 2160, height: 1216 });
    expect(editSize(4000, 600, { minSidePx: 720, maxSidePx: 2160 })).toBeUndefined();
  });
  it("clampFps: 24-60, unknown -> 30", () => {
    expect([clampFps(29.97, 24, 60), clampFps(15, 24, 60), clampFps(120, 24, 60), clampFps(NaN, 24, 60)]).toEqual([29.97, 24, 60, 30]);
  });
});
