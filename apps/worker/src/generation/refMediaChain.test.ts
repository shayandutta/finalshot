/**
 * GAPS_1126 #1 + #2 on a FAKE fal ($0, no network, no DB: fake prisma/storage, ffmpeg test media):
 * (a) the user's reference video + recording are cut, uploaded to (fake) fal storage and their links reach the Seedance
 *     reference-to-video request; the job record names them without links; no consent / not the owner = not sent;
 * (b) a shot without references sends exactly the request it sent before (same keys, no upload);
 * (c) the previous shot's last frame is used only when the shot continues in the same place: as the start image on a
 *     same-set-up image-to-video shot, as an extra reference on reference-to-video, never across a change.
 * The DB-backed processor run of the same is falRefs.e2e.test.ts.
 */
import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { FalH3Adapter, FalMixAdapter, H3Adapter, H3_MAX_R2V_MODEL, H3_TURBO_I2V_MODEL, KlingAdapter, SEEDANCE_REFERENCE_MODEL, SeedanceAdapter, type GenInput } from "@frameloop/providers";
import { ShotListSchema, type ShotList } from "@frameloop/shared";
import { uploadRefMedia } from "./refMedia";
import { chainedFrame, falTarget, nextShotContinues, takesReferenceImages } from "./chainFrame";

const ff = (() => { try { execFileSync("ffmpeg", ["-version"], { stdio: "ignore" }); return true; } catch { return false; } })();
const video = (w: number, h: number, sec: number) => execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", `testsrc=s=${w}x${h}:r=24:d=${sec}`, "-f", "lavfi", "-i", `sine=frequency=330:sample_rate=48000:duration=${sec}`, "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", "-f", "mp4", "-movflags", "frag_keyframe+empty_moov", "pipe:1"], { maxBuffer: 1 << 27 });
const wav = (sec: number) => execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000", "-t", String(sec), "-ac", "1", "-f", "wav", "pipe:1"], { maxBuffer: 1 << 26 });
const probe = (b: Buffer) => JSON.parse(execFileSync("ffprobe", ["-v", "error", "-show_entries", "stream=codec_type,width,height:format=duration", "-of", "json", "-i", "pipe:0"], { input: b }).toString()) as { streams: { codec_type: string; width?: number; height?: number }[]; format: { duration: string } };

/** A fake fal: storage initiate -> PUT (bytes kept) -> public link; queue submit records the body. */
function fakeFal() {
  const uploads: { name: string; type: string; bytes: Buffer }[] = [];
  const submits: { url: string; body: Record<string, unknown> }[] = [];
  const fetchFn = (async (url: string, init?: RequestInit) => {
    if (url.includes("/storage/upload/initiate")) {
      const b = JSON.parse(String(init?.body)) as { file_name: string; content_type: string };
      uploads.push({ name: b.file_name, type: b.content_type, bytes: Buffer.alloc(0) });
      const n = uploads.length;
      return new Response(JSON.stringify({ upload_url: `https://upload.fake/${n}?sig=SECRET`, file_url: `https://v3.fal.media/files/fake/${n}-${b.file_name}` }), { status: 200 });
    }
    if (url.startsWith("https://upload.fake/")) {
      uploads[uploads.length - 1]!.bytes = Buffer.from(init?.body as Uint8Array);
      return new Response("", { status: 200 });
    }
    submits.push({ url, body: JSON.parse(String(init?.body ?? "{}")) });
    return new Response(JSON.stringify({ request_id: `req-${submits.length}` }), { status: 200 });
  }) as unknown as typeof fetch;
  return { uploads, submits, auth: { key: "test-key", fetchFn } };
}

const owner = "u1";
function fakeDeps(files: Record<string, Buffer>, assets: Record<string, { userId?: string; hasFace?: boolean | null; consentAt?: Date | null }>) {
  return {
    prisma: {
      project: { findUnique: async () => ({ userId: owner }) },
      userAsset: { findUnique: async ({ where }: { where: { id: string } }) => (assets[where.id] ? { userId: owner, storageKey: `k/${where.id}`, status: "ready", hasFace: null, consentAt: null, ...assets[where.id] } : null) },
    } as never,
    storage: { get: async (k: string) => files[k.slice(2)]!, put: async () => undefined } as never,
  };
}
const genInput = (params: Record<string, unknown>, refImages = [Buffer.from("keyframe")]): GenInput => ({ nodeType: "shot_video", prompt: "she turns", seed: 1, width: 1280, height: 720, durationSec: 5, refImages, params });

describe("GAPS #1: the user's uploads reach Seedance reference-to-video", () => {
  it.skipIf(!ff)("(a) video segment + recording slice: cut, fitted, uploaded; links in the request, not in the record", async () => {
    const fal = fakeFal();
    const seed = new SeedanceAdapter(SEEDANCE_REFERENCE_MODEL, "720p", fal.auth);
    const deps = fakeDeps({ vid: video(1920, 1080, 8), aud: wav(6) }, { vid: { consentAt: new Date() }, aud: {} });
    const params = { motionPrompt: "x", durationSec: 5, speech: { assetId: "aud", inSec: 1, outSec: 4 }, refMedia: { videos: [{ assetId: "vid", role: "motion", inSec: 2, outSec: 6 }], audios: [{ assetId: "aud", inSec: 1, outSec: 4 }] } };
    const r = (await uploadRefMedia(deps, { projectId: "p1", params }, (b, t, n) => seed.upload(b, t, n)))!;
    expect(r.record.notSent).toEqual([]);
    expect(r.record.videos).toEqual([{ assetId: "vid", inSec: 2, outSec: 6, sec: 4, width: 1280, height: 720 }]);
    expect(r.record.audios).toEqual([{ assetId: "aud", inSec: 1, outSec: 4, sec: 3 }]);
    expect(JSON.stringify(r.record)).not.toContain("fal.media");
    // what was uploaded is what fal accepts: MP4 1280x720, no sound, 4 s; WAV 3 s
    const v = probe(fal.uploads[0]!.bytes);
    expect(fal.uploads[0]!.type).toBe("video/mp4");
    expect(v.streams.filter((s) => s.codec_type === "audio")).toHaveLength(0);
    expect(v.streams[0]).toMatchObject({ width: 1280, height: 720 });
    expect(Number(v.format.duration)).toBeCloseTo(4, 0);
    expect(fal.uploads[1]!.type).toBe("audio/wav");
    // the job-time params on the request: links reach fal, the legend names them, the price counts the 4 s
    await seed.submit(genInput({ ...params, ...r.params }, [Buffer.from("face"), Buffer.from("keyframe")]));
    const body = fal.submits[0]!.body;
    expect(fal.submits[0]!.url).toContain(SEEDANCE_REFERENCE_MODEL);
    expect(body.video_urls).toEqual([expect.stringMatching(/^https:\/\/v3\.fal\.media\/files\/fake\/1-reference-1\.mp4$/)]);
    expect(body.audio_urls).toEqual([expect.stringMatching(/2-voice-1\.wav$/)]);
    expect(body.prompt).toMatch(/@Video1: follow the motion/);
    expect(body.prompt).toMatch(/@Audio1: the line the person speaks/);
    expect(JSON.stringify(seed.describeRequest(genInput({ ...params, ...r.params })))).not.toContain("fal.media");
    expect(r.params.refVideoSec).toBe(4);
  }, 60_000);

  it.skipIf(!ff)("no consent on a video, or someone else's upload: not sent, recorded, priced at 0 reference seconds", async () => {
    const fal = fakeFal();
    const seed = new SeedanceAdapter(SEEDANCE_REFERENCE_MODEL, "720p", fal.auth);
    const deps = fakeDeps({ vid: video(1280, 720, 4), aud: wav(3) }, { vid: { hasFace: null, consentAt: null }, aud: { userId: "someone-else" } });
    const params = { refMedia: { videos: [{ assetId: "vid", role: "motion", inSec: 0, outSec: 3 }], audios: [{ assetId: "aud", inSec: 0, outSec: 2 }] } };
    const r = (await uploadRefMedia(deps, { projectId: "p1", params }, (b, t, n) => seed.upload(b, t, n)))!;
    expect(fal.uploads).toHaveLength(0);
    expect(r.record.notSent.map((n) => [n.assetId, n.reason])).toEqual([["vid", expect.stringMatching(/no consent/)], ["aud", "not this film owner's upload"]]);
    expect(seed.estimateUsd(genInput({ ...params, ...r.params }))).toBeCloseTo(seed.estimateUsd(genInput({})), 6);
  }, 60_000);

  it("(b) a shot without references: nothing uploaded, the request is the one it sent before", async () => {
    const fal = fakeFal();
    const i2v = new SeedanceAdapter("bytedance/seedance-2.0/image-to-video", "720p", fal.auth);
    expect(await uploadRefMedia(fakeDeps({}, {}), { projectId: "p1", params: { motionPrompt: "x" } }, () => { throw new Error("no upload expected"); })).toBeUndefined();
    await i2v.submit(genInput({ motionPrompt: "x", durationSec: 5 }));
    expect(Object.keys(fal.submits[0]!.body).sort()).toEqual(["aspect_ratio", "duration", "generate_audio", "image_url", "prompt", "resolution"]);
    const kling = new KlingAdapter("fal-ai/kling-video/v3/pro/image-to-video", fal.auth);
    await kling.submit(genInput({ motionPrompt: "x", durationSec: 5 }));
    expect(Object.keys(fal.submits[1]!.body).sort()).toEqual(["duration", "generate_audio", "prompt", "start_image_url"]);
    expect(fal.uploads).toHaveLength(0);
  });
});

// ---- GAPS #2 ----
const looks = { face: "f", hair: "h", build: "b", outfit: "o", footwear: "w" };
const plan = (shots: Partial<ShotList["shots"][number]>[]) => ShotListSchema.parse({
  title: "T", characters: [{ id: "c1", name: "Mira", description: "A woman.", appearance: looks }], subjects: [],
  locations: [{ id: "l1", name: "Room", description: "A room." }, { id: "l2", name: "Street", description: "A street." }],
  beats: [{ id: "b1", kind: "hook", text: "x", importance: 1 }],
  shots: shots.map((s, i) => ({ id: `s${i + 1}`, order: i + 1, beatId: "b1", characterIds: ["c1"], locationId: "l1", camera: "medium", firstFrame: "Mira.", action: "She walks.", durationSec: 4, ...s })),
});
function chainDeps(p: ShotList, prev: { status: string; outputKey?: string | null; returnedKey?: string }) {
  const read: string[] = [];
  return {
    read,
    deps: {
      prisma: {
        quickstartSession: { findFirst: async () => ({ plan: p }) },
        node: { findFirst: async () => ({ id: "n-prev", status: prev.status, outputKey: prev.outputKey ?? null }) },
        job: { findFirst: async () => ({ id: "j-prev", request: prev.returnedKey ? { returnedLastFrame: { key: prev.returnedKey } } : {} }) },
      } as never,
      storage: { get: async (k: string) => { read.push(k); return Buffer.from(`PNG:${k}`); } } as never,
    },
  };
}
const node = (planKey: string) => ({ id: "n-this", projectId: "p1", planKey, type: "shot_video", params: {} });
const fal = fakeFal();
const kling = new KlingAdapter("fal-ai/kling-video/v3/pro/image-to-video", fal.auth);
const i2v = new SeedanceAdapter("bytedance/seedance-2.0/image-to-video", "720p", fal.auth);
const r2v = new SeedanceAdapter(SEEDANCE_REFERENCE_MODEL, "720p", fal.auth);

describe("GAPS #2: the previous shot's last frame", () => {
  const done = { status: "succeeded", outputKey: "clip-prev.mp4", returnedKey: "clip-prev.last.png" };

  it("(c) same place, continues, same set-up: Seedance's returned last frame becomes the start image (i2v / Kling)", async () => {
    for (const target of [i2v, kling]) {
      const t = chainDeps(plan([{}, { continues: true }]), done);
      const c = await chainedFrame(t.deps, node("s2"), target);
      expect(c).toMatchObject({ kind: "use", use: "start image", record: { fromShotId: "s1", fromNodeId: "n-prev", fromJobId: "j-prev", source: "seedance return_last_frame", use: "start image" } });
      expect(t.read).toEqual(["clip-prev.last.png"]);
    }
  });

  it("(c) reference-to-video: an extra reference just before the keyframe, also across a new camera set-up", async () => {
    const t = chainDeps(plan([{}, { continues: true, camera: "close" }]), done);
    expect(await chainedFrame(t.deps, node("s2"), r2v)).toMatchObject({ kind: "use", use: "reference image" });
  });

  it("(c) never across a change: another place, no 'continues', a time jump, a planned morph, or a new set-up on i2v", async () => {
    const cases: [ShotList, RegExp][] = [
      [plan([{}, { locationId: "l2" }]), /continues/],
      [plan([{}, {}]), /continues/],
      [plan([{}, { continues: true, timePasses: true }]), /time passes/],
      [plan([{ spec: { transitionOut: "morph" } as never }, { continues: true }]), /deliberate change/],
      [plan([{}, { continues: true, camera: "close" }]), /new camera set-up/],
    ];
    for (const [p, why] of cases) {
      const t = chainDeps(p, done);
      const c = await chainedFrame(t.deps, node("s2"), kling);
      expect(c?.kind).toBe("skip");
      if (c?.kind === "skip" && c.record) expect(c.record.notUsed).toMatch(why);
      expect(t.read).toEqual([]);
    }
  });

  it("waits while the previous clip is being made; a failed previous clip is skipped (recorded)", async () => {
    expect(await chainedFrame(chainDeps(plan([{}, { continues: true }]), { status: "running" }).deps, node("s2"), kling)).toEqual({ kind: "wait", prevNodeId: "n-prev" });
    expect(await chainedFrame(chainDeps(plan([{}, { continues: true }]), { status: "failed" }).deps, node("s2"), kling)).toMatchObject({ kind: "skip", record: { notUsed: "the previous clip is failed" } });
  });

  it("only fal routes chain; fal:mix chains through the model it picks; Seedance i2v asks for the last frame only when the next shot continues", async () => {
    const mix = new FalMixAdapter(i2v, kling);
    expect(falTarget(mix, {})).toBe(kling);
    expect(falTarget(mix, { spec: { hero: true } })).toBe(i2v);
    expect(await chainedFrame(chainDeps(plan([{}, { continues: true }]), done).deps, node("s2"), undefined)).toBeUndefined();
    expect(await nextShotContinues(chainDeps(plan([{}, { continues: true }]), done).deps, { projectId: "p1", planKey: "s1" })).toBe(true);
    expect(await nextShotContinues(chainDeps(plan([{}, { locationId: "l2" }]), done).deps, { projectId: "p1", planKey: "s1" })).toBe(false);
    expect(await nextShotContinues(chainDeps(plan([{}, { continues: true }]), done).deps, { projectId: "p1", planKey: "s2" })).toBe(false);
  });
});

describe("H3 route (fal:h3, 2026-11-29): chaining through the endpoint it picks", () => {
  const done = { status: "succeeded", outputKey: "clip-prev.mp4", returnedKey: "clip-prev.last.png" };
  const h3r = new H3Adapter(H3_MAX_R2V_MODEL, fal.auth);
  const h3t = new H3Adapter(H3_TURBO_I2V_MODEL, fal.auth);
  const router = new FalH3Adapter(h3r, h3t);

  it("references -> Max r2v (an extra reference image, also across a new set-up); none -> Turbo (start image, same set-up only)", async () => {
    expect(falTarget(router, { userRefs: ["person"] })).toBe(h3r);
    expect(falTarget(router, {})).toBe(h3t);
    expect(takesReferenceImages(h3r)).toBe(true);
    expect(takesReferenceImages(h3t)).toBe(false);
    expect(takesReferenceImages(r2v)).toBe(true);
    expect(takesReferenceImages(kling)).toBe(false);
    expect(await chainedFrame(chainDeps(plan([{}, { continues: true, camera: "close" }]), done).deps, node("s2"), h3r)).toMatchObject({ kind: "use", use: "reference image" });
    expect(await chainedFrame(chainDeps(plan([{}, { continues: true }]), done).deps, node("s2"), h3t)).toMatchObject({ kind: "use", use: "start image" });
    const c = await chainedFrame(chainDeps(plan([{}, { continues: true, camera: "close" }]), done).deps, node("s2"), h3t);
    expect(c?.kind === "skip" && c.record?.notUsed).toMatch(/new camera set-up/);
  });

  it("r2v sends the chained frame as the last reference image; the keyframe stays the first frame (image_url)", async () => {
    const f = fakeFal();
    const a = new H3Adapter(H3_MAX_R2V_MODEL, f.auth);
    const input: GenInput = { nodeType: "shot_video", prompt: "p", seed: 1, width: 1280, height: 720, durationSec: 5, refImages: [Buffer.from("mira"), Buffer.from("prev-last"), Buffer.from("keyframe")], refLabels: [{ kind: "person", name: "Mira" }], params: { chainedFrame: true, userRefs: ["person"] } };
    await a.submit(input);
    const body = f.submits[0]!.body;
    const uri = (s: string) => `data:image/png;base64,${Buffer.from(s).toString("base64")}`;
    expect(body.image_url).toBe(uri("keyframe"));
    expect(body.reference_image_urls).toEqual([uri("mira"), uri("prev-last")]);
    expect(String(body.prompt)).toMatch(/^Image 1 is Mira: .* Image 2 is the last instant of the previous shot/);
  });
});
