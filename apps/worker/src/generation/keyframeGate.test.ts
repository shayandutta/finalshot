import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { promisify } from "node:util";
import { createPrisma, createStorage, loadEnv } from "@frameloop/db";
import { FixtureTransport, LlmClient } from "@frameloop/llm";
import { ProviderRegistry } from "@frameloop/providers";
import { keyframeGateProblems, scoreShot } from "@frameloop/shared";
import type { Job as BullJob } from "bullmq";
import { Redis } from "ioredis";
import pino from "pino";
import type { Deps } from "../deps";
import { handleGeneration } from "./processor";
import { buildPrompt } from "./prompt";
import { probeVideo } from "../media/frames";

/**
 * HOTFIX ("The Ascent": keyframes copied the front/side/back sheet, three copies of one man):
 * every keyframe is checked before it can feed a video. Real mock image provider + MinIO +
 * test DB; the judge is the fixture LLM (three-copies / anime / default replies).
 */
loadEnv();
process.env.KEYFRAME_GATE = "1";
const run = promisify(execFile);
const prisma = createPrisma();
const redis = new Redis(process.env.REDIS_URL!);
const userId = `gate-test-${randomUUID()}`;
const llm = new LlmClient(new FixtureTransport(join(process.cwd(), "../../fixtures/llm")), { afterCall: async (c) => void (await prisma.llmCall.create({ data: c })) });
const deps: Deps = { prisma, redis, storage: createStorage(process.env as never), registry: new ProviderRegistry("mock"), llm, logger: pino({ level: "silent" }) };

const png = async (src: string) => (await run("ffmpeg", ["-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", src, "-frames:v", "1", "-f", "image2pipe", "-vcodec", "png", "-"], { encoding: "buffer" })).stdout as Buffer;

/** 1 character + location (generated) -> keyframe (job queued) -> video. */
async function shot(action: string) {
  const p = await prisma.project.create({ data: { userId, title: "gate" } });
  const ready = async (type: "character_sheet" | "location_ref", description: string) => {
    const n = await prisma.node.create({ data: { projectId: p.id, type, params: { description }, provider: "mock", modelId: "mock:image", seed: 1, status: "succeeded", outputHash: "h" } });
    const key = `projects/${p.id}/nodes/${n.id}/ref.png`;
    await deps.storage.put(key, await png("color=c=gray:s=320x240"), "image/png");
    return prisma.node.update({ where: { id: n.id }, data: { outputKey: key } });
  };
  const char = await ready("character_sheet", "The Man: grey jacket");
  const loc = await ready("location_ref", "a green field");
  const kf = await prisma.node.create({ data: { projectId: p.id, type: "shot_keyframe", params: { action, camera: "wide" }, provider: "mock", modelId: "mock:image", seed: 5, status: "queued", approved: true } }); // Part D: the storyboard approved it
  const vid = await prisma.node.create({ data: { projectId: p.id, type: "shot_video", params: { motionPrompt: "he looks up", durationSec: 3 }, provider: "mock", modelId: "mock:video", seed: 6, status: "queued" } });
  await prisma.edge.createMany({ data: [
    { projectId: p.id, fromNodeId: char.id, toNodeId: kf.id }, { projectId: p.id, fromNodeId: loc.id, toNodeId: kf.id }, { projectId: p.id, fromNodeId: kf.id, toNodeId: vid.id },
  ] });
  const job = (nodeId: string) => prisma.job.create({ data: { projectId: p.id, nodeId, kind: "generation", provider: "mock", costEstimate: 1, inputHash: "h", idempotencyKey: randomUUID() } });
  return { kf, vid, kfJob: await job(kf.id), vidJob: await job(vid.id) };
}

const bull = (jobId: string) => ({ data: { jobId }, attemptsMade: 0, opts: { attempts: 3 }, moveToDelayed: async () => undefined } as unknown as BullJob<{ jobId: string }>);

beforeAll(async () => { await prisma.user.create({ data: { id: userId, name: "gate test" } }); });
afterAll(async () => {
  await prisma.project.deleteMany({ where: { userId } });
  await prisma.user.delete({ where: { id: userId } });
  await Promise.all([prisma.$disconnect(), redis.quit()]);
});

describe("keyframe gate", () => {
  it("a keyframe with 3 copies of the same person is rejected (after one retry) and never reaches video", async () => {
    const s = await shot("[fixture:three-copies] The man stands in the field looking up");
    await handleGeneration(deps, bull(s.kfJob.id));
    const job = await prisma.job.findUniqueOrThrow({ where: { id: s.kfJob.id } });
    expect(job.status).toBe("failed");
    expect(job.error).toBe("Keyframe rejected after 2 tries: the same person appears 3 times (copied the reference layout)");
    const gate = (job.request as { gate: { ok: boolean; people: number }[]; gateRetry?: boolean });
    expect(gate.gate.map((g) => [g.ok, g.people])).toEqual([[false, 3], [false, 3]]); // regenerated once
    expect(gate.gateRetry).toBe(true);
    expect((await prisma.node.findUniqueOrThrow({ where: { id: s.kf.id } })).status).toBe("failed");

    // its video job refuses to run: the keyframe is not generated
    await handleGeneration(deps, bull(s.vidJob.id));
    const vid = await prisma.job.findUniqueOrThrow({ where: { id: s.vidJob.id } });
    expect(vid.status).toBe("failed");
    expect(vid.providerJobId).toBeNull(); // never submitted to a video provider
  });

  it("a non-photograph keyframe is rejected", async () => {
    const s = await shot("[fixture:anime] The man smiles");
    await handleGeneration(deps, bull(s.kfJob.id));
    expect((await prisma.job.findUniqueOrThrow({ where: { id: s.kfJob.id } })).error).toMatch(/looks like anime, not a photograph/);
  });

  it("a good keyframe (one photographic person, as planned) passes on the first try", async () => {
    const s = await shot("The man stands in the field looking up");
    await handleGeneration(deps, bull(s.kfJob.id));
    const job = await prisma.job.findUniqueOrThrow({ where: { id: s.kfJob.id } });
    expect(job.status).toBe("succeeded");
    expect((job.request as { gate: { ok: boolean }[] }).gate).toEqual([expect.objectContaining({ ok: true, people: 1 })]);
    // the shot it feeds now has a living-still preview to watch while its real clip renders
    expect((await prisma.node.findUniqueOrThrow({ where: { id: s.vid.id } })).previewKey).toMatch(/preview\.mp4$/);
  });

  it("the living still (now only the GPU fallback) renders locally with ffmpeg, with sound, $0", async () => {
    const s = await shot("The man stands in the field looking up");
    await handleGeneration(deps, bull(s.kfJob.id));
    await prisma.node.update({ where: { id: s.kf.id }, data: { status: "succeeded" } }); // hand-made graph: hashes are fake
    await prisma.node.update({ where: { id: s.vid.id }, data: { modelId: "still:ffmpeg", provider: "still", params: { motionPrompt: "wind moves the grass", durationSec: 3, motion: "ambient" } } });
    await handleGeneration(deps, bull(s.vidJob.id));
    const job = await prisma.job.findUniqueOrThrow({ where: { id: s.vidJob.id } });
    expect(job.status).toBe("succeeded");
    expect(Number(job.costUsd ?? 0)).toBe(0);
    const info = await probeVideo(await deps.storage.get(job.outputKey!));
    expect(info.audio).toBe(true);
    expect(Math.abs(info.duration - 3)).toBeLessThan(0.1);
  }, 240_000); // 4x supersampled zoompan (no shake) takes ~45 s per 5 s of 720p
});

describe("keyframeGateProblems", () => {
  const yes = { answer: "yes" as const, reason: "fine" };
  const checks = { photograph: yes, peopleCount: yes, cameraSize: yes, pose: yes, action: yes, setting: yes, identity: yes, outfit: yes, anatomy: yes };
  const v = (over: object = {}) => scoreShot({ medium: "photograph", mediumConsistent: true, people: 1, samePersonRepeated: false, interior: false, checks, reason: "ok", ...over });
  it("counts people against the plan", () => {
    expect(keyframeGateProblems(v(), 1)).toEqual([]);
    expect(keyframeGateProblems(v({ people: 2 }), 1)).toEqual(["2 people in frame, 1 planned"]);
    expect(keyframeGateProblems(v({ people: 2 }), 2)).toEqual([]);
    expect(keyframeGateProblems(v({ people: 0 }), 1)).toEqual(["0 people in frame, 1 planned"]);
  });
  it("hard fails and a shot that misses its plan block; a soft no (outfit) is amber, not a block", () => {
    expect(keyframeGateProblems(v({ medium: "anime" }), 1)).toEqual(["looks like anime, not a photograph"]);
    expect(keyframeGateProblems(v({ checks: { ...checks, action: { answer: "no", reason: "faces the camera" } } }), 1)).toEqual(["action doesn't match the plan: faces the camera"]);
    expect(keyframeGateProblems(v({ interior: true }), 1, { interior: false })).toEqual(["indoors, but the place is outdoors"]);
    expect(keyframeGateProblems(v({ checks: { ...checks, outfit: { answer: "no", reason: "wrong jacket" } } }), 1)).toEqual([]);
  });
});

describe("character reference prompt", () => {
  it("asks for ONE front-facing full-body photo, never a multi-view sheet", () => {
    const p = buildPrompt({ type: "character_sheet", params: { description: "The Man: grey jacket" }, seed: 1 }, []);
    expect(p).toMatch(/^Full-body 35mm photograph of one person/);
    expect(p).toMatch(/head to shoes/);
    expect(p).not.toMatch(/sheet|side and back|views,|character/i);
  });
});

describe("reference check (§5.10 item 1: a drawn reference makes every keyframe drawn)", () => {
  async function ref(type: "character_sheet" | "location_ref", description: string) {
    const p = await prisma.project.create({ data: { userId, title: "ref gate" } });
    const n = await prisma.node.create({ data: { projectId: p.id, type, params: { description }, provider: "mock", modelId: "mock:image", seed: 3, status: "queued" } });
    const job = await prisma.job.create({ data: { projectId: p.id, nodeId: n.id, kind: "generation", provider: "mock", costEstimate: 1, inputHash: "h", idempotencyKey: randomUUID() } });
    await handleGeneration(deps, bull(job.id));
    return prisma.job.findUniqueOrThrow({ where: { id: job.id } });
  }
  it("a drawn (anime) character reference is rejected, so no keyframe can copy its style", async () => {
    const job = await ref("character_sheet", "[fixture:anime] Leo: slim, glasses");
    expect(job.status).toBe("failed");
    expect(job.error).toBe("Reference rejected after 3 tries: looks like anime, not a photograph"); // references retry up to 3x since 5511700 (judge v16)
  });
  it("a place reference must show nobody: a plate with a person FAILS its check, 3 attempts, kept only as the flagged last resort", async () => {
    const job = await ref("location_ref", "[fixture:default] Bedroom: wooden walls"); // fixture judge sees 1 person every time
    const gates = (job.request as { gate?: { ok: boolean; problems: string[]; warnings: string[] }[] }).gate ?? [];
    expect(gates).toHaveLength(3); // the first try + 2 regenerations ("empty, one terrain")
    expect(gates.every((g) => !g.ok && g.problems.includes("1 person in frame, 0 planned"))).toBe(true);
    // the scene's place image is never skipped: the best of 3 is kept, with the problem on record
    expect(job.status).toBe("succeeded");
    const prompts = (await prisma.job.findUniqueOrThrow({ where: { id: job.id } })).request as { prompt?: string };
    expect(prompts.prompt).toMatch(/An empty place with nobody in it\. One single coherent place and one terrain throughout/);
  });
  it("a photographic one-person character reference passes", async () => {
    const job = await ref("character_sheet", "Leo: slim, glasses");
    expect(job.status).toBe("succeeded");
  });
});

