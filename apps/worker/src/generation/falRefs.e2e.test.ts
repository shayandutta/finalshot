import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { createPrisma, createStorage, loadEnv, projectHashes } from "@frameloop/db";
import { FixtureTransport, LlmClient } from "@frameloop/llm";
import { falSpentUsd, ProviderRegistry, SEEDANCE_REFERENCE_MODEL } from "@frameloop/providers";
import { resolveSpec, seedanceUsd, ShotListSchema } from "@frameloop/shared";
import type { Job as BullJob } from "bullmq";
import { Redis } from "ioredis";
import pino from "pino";
import type { Deps } from "../deps";
import { handleGeneration } from "./processor";

/**
 * GAPS_1126 #1 + #2 through the real worker job path on a FAKE fal (no network, $0), like falMix.e2e:
 * (a) shot 1 on Seedance reference-to-video with the user's (consented) reference video: the segment is uploaded to fal
 *     storage at job time and its link reaches the request (video_urls); the job record names it without the link;
 *     Seedance's returned last frame is stored with the take;
 * (b) shot 3 (no references, another place) sends the same Kling request as before (no upload, no chained frame);
 * (c) shot 2 continues shot 1 in the same place with the same set-up: its Kling start image IS shot 1's returned last
 *     frame, recorded; shot 3 (another place) is never chained.
 */
loadEnv();
const dir = mkdtempSync(join(tmpdir(), "falrefs-"));
process.env.SPEND_LEDGER_FILE = join(dir, "ledger.jsonl");
process.env.CLIP_RETAKE = "0";
process.env.BEST_OF = "";
const clip = join(dir, "clip.mp4");
execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "testsrc=size=1280x720:rate=24:duration=5", "-pix_fmt", "yuv420p", "-y", clip]);
const lastFrame = join(dir, "last.png");
execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "color=c=red:size=1280x720", "-frames:v", "1", "-y", lastFrame]);
const refVideo = execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "testsrc=size=1920x1080:rate=24:duration=8", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-f", "mp4", "-movflags", "frag_keyframe+empty_moov", "pipe:1"], { maxBuffer: 1 << 27 });

const sent: { url: string; body: Record<string, unknown> }[] = [];
const uploads: string[] = [];
const fetchFn = (async (url: string, init?: RequestInit) => {
  if (url.includes("/storage/upload/initiate")) {
    const n = uploads.push(String(JSON.parse(String(init!.body)).file_name));
    return new Response(JSON.stringify({ upload_url: `https://upload.fake/${n}?sig=x`, file_url: `https://v3.fal.media/files/fake/${n}.mp4` }), { status: 200 });
  }
  if (url.startsWith("https://upload.fake/")) return new Response("", { status: 200 });
  if (init?.method === "POST") {
    sent.push({ url, body: JSON.parse(String(init.body)) });
    return new Response(JSON.stringify({ request_id: `req-${sent.length}` }), { status: 200 });
  }
  if (url.endsWith("/status")) return new Response(JSON.stringify({ status: "COMPLETED" }), { status: 200 });
  const seedance = url.includes("bytedance/");
  return new Response(JSON.stringify({ video: { url: pathToFileURL(clip).href }, ...(seedance ? { last_frame: { url: pathToFileURL(lastFrame).href } } : {}) }), { status: 200 });
}) as unknown as typeof fetch;

const prisma = createPrisma();
const redis = new Redis(process.env.REDIS_URL!);
const userId = `falrefs-test-${randomUUID()}`;
const registry = new ProviderRegistry("free", {
  paid: { fal: { key: "test-key", fetchFn }, draftModel: "bytedance/seedance-2.0/fast/image-to-video", finalModel: "bytedance/seedance-2.0/image-to-video", openai: { apiKey: "", model: "gpt-image-2", quality: "medium" }, falBudget: { capUsd: 20, spentUsd: () => falSpentUsd(process.env.SPEND_LEDGER_FILE!) } },
});
const deps: Deps = {
  prisma, redis, storage: createStorage(process.env as never), registry,
  llm: new LlmClient(new FixtureTransport(join(process.cwd(), "../../fixtures/llm"))), logger: pino({ level: "silent" }),
};

const looks = { face: "f", hair: "h", build: "b", outfit: "o", footwear: "w" };
const plan = ShotListSchema.parse({
  title: "Room", characters: [{ id: "c1", name: "Mira", description: "A woman.", appearance: looks }], subjects: [],
  locations: [{ id: "l1", name: "Room", description: "A small room." }, { id: "l2", name: "Street", description: "A tram street." }],
  beats: [{ id: "b1", kind: "hook", text: "x", importance: 1 }],
  shots: [
    { id: "sh1", order: 1, beatId: "b1", characterIds: ["c1"], locationId: "l1", camera: "medium", firstFrame: "Mira stands.", action: "She turns.", durationSec: 4 },
    { id: "sh2", order: 2, beatId: "b1", characterIds: ["c1"], locationId: "l1", camera: "medium", firstFrame: "Mira mid-turn.", action: "She keeps turning.", durationSec: 4, continues: true },
    { id: "sh3", order: 3, beatId: "b1", characterIds: ["c1"], locationId: "l2", camera: "wide", firstFrame: "Mira on a street.", action: "She walks.", durationSec: 4 },
  ],
});

beforeAll(async () => { await prisma.user.create({ data: { id: userId, name: "fal refs test" } }); });
afterAll(async () => {
  await prisma.project.deleteMany({ where: { userId } });
  await prisma.userAsset.deleteMany({ where: { userId } });
  await prisma.user.delete({ where: { id: userId } });
  await Promise.all([prisma.$disconnect(), redis.quit()]);
});

async function shot(projectId: string, planKey: string, modelId: string, params: Record<string, unknown>, jobRequest?: Record<string, unknown>) {
  const key = `falrefs/${randomUUID()}.png`;
  const png = execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "color=c=orange:size=1280x720", "-frames:v", "1", "-f", "image2pipe", "-vcodec", "png", "-"]);
  await deps.storage.put(key, png, "image/png");
  const kf = await prisma.node.create({ data: { projectId, type: "shot_keyframe", params: { action: "x", camera: "medium" }, provider: "mock", modelId: "mock:image", seed: 1, status: "succeeded", approved: true, outputKey: key, planKey } });
  const vid = await prisma.node.create({ data: { projectId, type: "shot_video", params: { motionPrompt: "she turns", durationSec: 4, ...params }, provider: "fal", modelId, seed: 2, status: "queued", planKey } });
  await prisma.edge.create({ data: { projectId, fromNodeId: kf.id, toNodeId: vid.id } });
  // the node's real recipe hash (as the API sets it), so the finished clip is "succeeded", not "stale", and can be chained
  const inputHash = (await projectHashes(prisma, projectId)).hashes.get(vid.id) ?? randomUUID();
  const job = await prisma.job.create({ data: { projectId, nodeId: vid.id, kind: "generation", provider: modelId, costEstimate: 0, estimateUsd: 1, inputHash, idempotencyKey: randomUUID(), ...(jobRequest ? { request: jobRequest as never } : {}) } });
  const bull = { data: { jobId: job.id }, attemptsMade: 0, opts: { attempts: 3 }, moveToDelayed: async () => undefined } as unknown as BullJob<{ jobId: string }>;
  await handleGeneration(deps, bull);
  return { job: await prisma.job.findUniqueOrThrow({ where: { id: job.id } }), png };
}

describe("GAPS #1 + #2 end to end (fake fal)", () => {
  it("references reach Seedance r2v; the next same-place shot starts from its returned last frame; another place never does", async () => {
    const p = await prisma.project.create({ data: { userId, title: "fal refs", aspect: "16:9" } });
    await prisma.quickstartSession.create({ data: { projectId: p.id, messages: [], plan: plan as never, status: "generating" } });
    const assetKey = `falrefs/${randomUUID()}.mp4`;
    await deps.storage.put(assetKey, refVideo, "video/mp4");
    const asset = await prisma.userAsset.create({ data: { userId, storageKey: assetKey, mimeType: "video/mp4", sizeBytes: refVideo.length, status: "ready", kind: "video", consentAt: new Date() } });

    // (a) shot 1: reference-to-video with the user's video segment
    const s1 = await shot(p.id, "sh1", `fal:${SEEDANCE_REFERENCE_MODEL}`, { refMedia: { videos: [{ assetId: asset.id, role: "motion", inSec: 1, outSec: 4 }] } });
    expect(s1.job.status, s1.job.error ?? "").toBe("succeeded");
    expect(uploads).toEqual(["reference-1.mp4"]);
    expect(sent[0]!.url).toContain(SEEDANCE_REFERENCE_MODEL);
    expect(sent[0]!.body.video_urls).toEqual(["https://v3.fal.media/files/fake/1.mp4"]);
    expect(sent[0]!.body.return_last_frame).toBe(true);
    const r1 = s1.job.request as Record<string, any>;
    expect(r1.refMedia.videos).toEqual([expect.objectContaining({ assetId: asset.id, inSec: 1, outSec: 4, sec: 3 })]);
    expect(JSON.stringify(r1)).not.toContain("fal.media");
    expect(r1.returnedLastFrame.key).toMatch(/\.last\.png$/);
    expect((await deps.storage.get(r1.returnedLastFrame.key)).equals(readFileSync(lastFrame))).toBe(true);
    // the ledger prices the 3 uploaded reference seconds
    const line = readFileSync(process.env.SPEND_LEDGER_FILE!, "utf8").trim().split("\n").map((l) => JSON.parse(l))[0];
    expect(line.app).toBe("fal");
    expect(Number(s1.job.costUsd)).toBeCloseTo(seedanceUsd(SEEDANCE_REFERENCE_MODEL, 1280, 720, 5, { inputVideoSec: 3 }), 3);

    // (c) shot 2 continues in the same place, same set-up: Kling (fal:mix value side) starts from shot 1's returned frame
    const s2 = await shot(p.id, "sh2", "fal:mix", {});
    expect(s2.job.status, s2.job.error ?? "").toBe("succeeded");
    expect(sent[1]!.url).toContain("fal-ai/kling-video/v3/pro/image-to-video");
    expect(sent[1]!.body.start_image_url).toBe(`data:image/png;base64,${readFileSync(lastFrame).toString("base64")}`);
    expect((s2.job.request as Record<string, any>).chainedFrame).toMatchObject({ fromShotId: "sh1", fromJobId: s1.job.id, source: "seedance return_last_frame", use: "start image" });

    // (b) + (c) shot 3: another place, no references: the plain Kling request, its own keyframe, no upload, no chain
    const s3 = await shot(p.id, "sh3", "fal:mix", {});
    expect(s3.job.status, s3.job.error ?? "").toBe("succeeded");
    expect(Object.keys(sent[2]!.body).sort()).toEqual(["duration", "generate_audio", "prompt", "start_image_url"]);
    expect(sent[2]!.body.start_image_url).toBe(`data:image/png;base64,${s3.png.toString("base64")}`);
    expect((s3.job.request as Record<string, any>).chainedFrame).toBeUndefined();
    expect((s3.job.request as Record<string, any>).refMedia).toBeUndefined();
    expect(uploads).toHaveLength(1);
  }, 180_000);

  it("Leftovers L1: fal:mix hero shot with the user's motion reference -> Seedance REFERENCE-to-video (@Video1, keyframe as the last reference image); recorded", async () => {
    const p = await prisma.project.create({ data: { userId, title: "fal mix refs", aspect: "16:9" } });
    await prisma.quickstartSession.create({ data: { projectId: p.id, messages: [], plan: plan as never, status: "generating" } });
    const assetKey = `falrefs/${randomUUID()}.mp4`;
    await deps.storage.put(assetKey, refVideo, "video/mp4");
    const asset = await prisma.userAsset.create({ data: { userId, storageKey: assetKey, mimeType: "video/mp4", sizeBytes: refVideo.length, status: "ready", kind: "video", consentAt: new Date() } });
    const before = sent.length, uploadsBefore = uploads.length;
    const s = await shot(p.id, "sh1", "fal:mix", { spec: { ...resolveSpec(plan, plan.shots[0]!), hero: true }, refMedia: { videos: [{ assetId: asset.id, role: "motion", inSec: 1, outSec: 4 }] } });
    expect(s.job.status, s.job.error ?? "").toBe("succeeded");
    expect(sent).toHaveLength(before + 1);
    const req = sent[before]!;
    expect(req.url).toContain(SEEDANCE_REFERENCE_MODEL);
    expect(uploads.length).toBe(uploadsBefore + 1);
    expect(req.body.video_urls).toEqual([`https://v3.fal.media/files/fake/${uploadsBefore + 1}.mp4`]);
    // the approved keyframe is the LAST reference image (not a start_image_url / first-frame lock)
    expect(req.body.start_image_url).toBeUndefined();
    expect((req.body.image_urls as string[]).at(-1)).toBe(`data:image/png;base64,${s.png.toString("base64")}`);
    expect(String(req.body.prompt)).toMatch(/@Video1/);
    const r = s.job.request as Record<string, any>;
    expect(r.route).toMatch(/premium reference-to-video/);
    expect(r.refMedia.videos).toEqual([expect.objectContaining({ assetId: asset.id, sec: 3 })]);
    expect(JSON.stringify(r)).not.toContain("fal.media");
    expect(Number(s.job.costUsd)).toBeCloseTo(seedanceUsd(SEEDANCE_REFERENCE_MODEL, 1280, 720, 5, { inputVideoSec: 3 }), 3);
    // a hero without an upload on the same route stays image-to-video (exact first frame)
    const p2 = await prisma.project.create({ data: { userId, title: "fal mix hero", aspect: "16:9" } });
    await prisma.quickstartSession.create({ data: { projectId: p2.id, messages: [], plan: plan as never, status: "generating" } });
    const h = await shot(p2.id, "sh1", "fal:mix", { spec: { ...resolveSpec(plan, plan.shots[0]!), hero: true } });
    expect(h.job.status, h.job.error ?? "").toBe("succeeded");
    expect(sent.at(-1)!.url).toContain("bytedance/seedance-2.0/image-to-video");
    expect((h.job.request as Record<string, any>).route).toMatch(/^premium \(/);
  }, 180_000);

  it("Leftovers L1: a re-made follower keeps its rechain record and continues from the previous shot's CURRENT take", async () => {
    const p = await prisma.project.create({ data: { userId, title: "fal rechain", aspect: "16:9" } });
    await prisma.quickstartSession.create({ data: { projectId: p.id, messages: [], plan: plan as never, status: "generating" } });
    const s1 = await shot(p.id, "sh1", "fal:mix", {});
    expect(s1.job.status, s1.job.error ?? "").toBe("succeeded");
    const rechain = { after: "retake", ofShotId: "sh1", ofNodeId: s1.job.nodeId, staleFromJobId: "old-take", reason: "continues shot sh1, which gets a new take" };
    const s2 = await shot(p.id, "sh2", "fal:mix", {}, { rechain });
    expect(s2.job.status, s2.job.error ?? "").toBe("succeeded");
    const r = s2.job.request as Record<string, any>;
    expect(r.rechain).toEqual(rechain);
    expect(r.chainedFrame).toMatchObject({ fromShotId: "sh1", fromJobId: s1.job.id, use: "start image" });
  }, 180_000);
});
