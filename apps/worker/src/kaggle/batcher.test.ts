import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { availableCredits, createPrisma, createStorage, holdCredits, loadEnv, projectHashes } from "@frameloop/db";
import { FixtureTransport, LlmClient } from "@frameloop/llm";
import { createKaggleBudget, KAGGLE_MODEL_ID, KaggleVideoAdapter, ProviderRegistry } from "@frameloop/providers";
import { Redis } from "ioredis";
import pino from "pino";
import type { Deps } from "../deps";
import { createKaggleBatcher } from "./batcher";

/**
 * Milestone 9b: the whole Kaggle flow against a fake kaggle CLI (seconds, not
 * half an hour): collect ready shots -> upload manifest + keyframes -> push ->
 * poll -> import clips -> complete jobs (credits captured, continuity queued).
 */
loadEnv();
const run = promisify(execFile);
const prisma = createPrisma();
const redis = new Redis(process.env.REDIS_URL!);
const userId = `kaggle-test-${randomUUID()}`;
const prefix = `frameloop:test:kaggle:${randomUUID()}`;
let state = "";
let clip = "";

const deps: Deps = {
  prisma, redis, storage: createStorage(process.env as never), registry: new ProviderRegistry("mock"),
  llm: new LlmClient(new FixtureTransport(join(process.cwd(), "../../fixtures/llm"))), logger: pino({ level: "silent" }),
};

function batcher(scenario: string, weeklyMinutes = 1500) {
  process.env.FAKE_KAGGLE_SCENARIO = scenario;
  const adapter = new KaggleVideoAdapter({
    cliPath: join(process.cwd(), "test/fake-kaggle.mjs"), username: "tester", key: "KGAT_fake_secret",
    datasetSlug: "tester/frameloop-inputs", kernelSlug: "tester/frameloop-video", notebookPath: join(process.cwd(), "../../kaggle/frameloop_video.ipynb"),
  });
  return createKaggleBatcher(deps, {
    adapter, budget: createKaggleBudget(redis, weeklyMinutes, prefix), maxShots: 8, maxClipSeconds: 3, smoke: true,
    runsDir: join(state, "runs"), stateKey: `${prefix}:active-run`,
  });
}

/** n shots, each: keyframe (generated, PNG in MinIO) -> Kaggle video node with a queued job + credit hold. */
async function project(n: number) {
  const p = await prisma.project.create({ data: { userId, title: "kaggle" } });
  const png = (await run("ffmpeg", ["-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", "color=c=gray:s=832x480", "-frames:v", "1", "-f", "image2pipe", "-vcodec", "png", "-"], { encoding: "buffer" })).stdout as Buffer;
  const jobs: string[] = [];
  for (let i = 0; i < n; i++) {
    const kf = await prisma.node.create({ data: { projectId: p.id, type: "shot_keyframe", params: { action: `shot ${i}`, camera: "wide" }, provider: "cloudflare", modelId: "cf:x", seed: 1, status: "succeeded", outputHash: "h", approved: true } });
    const key = `projects/${p.id}/nodes/${kf.id}/kf.png`;
    await deps.storage.put(key, png, "image/png");
    await prisma.node.update({ where: { id: kf.id }, data: { outputKey: key } });
    const vid = await prisma.node.create({ data: { projectId: p.id, type: "shot_video", params: { motionPrompt: "slow push in", durationSec: 4 }, provider: "kaggle", modelId: KAGGLE_MODEL_ID, seed: 7 + i, status: "queued" } });
    await prisma.edge.create({ data: { projectId: p.id, fromNodeId: kf.id, toNodeId: vid.id } });
    const job = await prisma.job.create({ data: { projectId: p.id, nodeId: vid.id, kind: "generation", provider: KAGGLE_MODEL_ID, costEstimate: 16, inputHash: `vh${i}`, idempotencyKey: randomUUID() } });
    await prisma.$transaction((tx) => holdCredits(tx, { userId, jobId: job.id, amount: 16 }));
    jobs.push(job.id);
  }
  // jobs carry the node's real content hash, as the API would set it
  const { hashes } = await projectHashes(prisma, p.id);
  for (const job of await prisma.job.findMany({ where: { id: { in: jobs } } })) {
    await prisma.job.update({ where: { id: job.id }, data: { inputHash: hashes.get(job.nodeId)! } });
  }
  return jobs;
}

/** Tick until the run has started and finished (the fake reports RUNNING once, then done). */
async function runToEnd(b: ReturnType<typeof batcher>) {
  for (let i = 0; i < 6; i++) await b.tick();
  expect(await b.getState()).toBeNull();
}
const jobs = (ids: string[]) => prisma.job.findMany({ where: { id: { in: ids } }, orderBy: { createdAt: "asc" } });

beforeAll(async () => {
  state = await mkdtemp(join(tmpdir(), "fl-kaggle-"));
  process.env.FAKE_KAGGLE_STATE = state;
  clip = join(state, "clip.mp4");
  await run("ffmpeg", ["-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", "testsrc=s=832x480:d=1", "-pix_fmt", "yuv420p", clip]);
  process.env.FAKE_KAGGLE_CLIP = clip;
  await prisma.user.create({ data: { id: userId, name: "kaggle test" } });
  await prisma.creditEntry.create({ data: { userId, type: "grant", amount: 1000, idempotencyKey: `grant:${userId}` } });
});
afterAll(async () => {
  await prisma.project.deleteMany({ where: { userId } });
  await prisma.creditEntry.deleteMany({ where: { userId } });
  await prisma.user.delete({ where: { id: userId } });
  const keys = await redis.keys(`${prefix}*`);
  if (keys.length) await redis.del(...keys);
  await Promise.all([prisma.$disconnect(), redis.quit(), rm(state, { recursive: true, force: true })]);
});

describe("Kaggle batcher", () => {
  it("runs 3 shots in one batch: clips imported, credits captured, continuity queued", async () => {
    const ids = await project(3);
    const b = batcher("ok");
    await b.tick(); // starts the run
    const manifest = JSON.parse(await readFile(join(state, "manifest.json"), "utf8"));
    expect(manifest.shots.map((s: { shotId: string }) => s.shotId)).toEqual(ids);
    expect(manifest.shots[0]).toMatchObject({ width: 832, height: 480, numFrames: 17, fps: 24, seed: 7 });
    const meta = JSON.parse(await readFile(join(state, "kernel-metadata.json"), "utf8"));
    expect(meta).toMatchObject({ is_private: true, enable_gpu: true, enable_internet: true, dataset_sources: ["tester/frameloop-inputs"] });
    expect(await readFile(join(state, "auth.txt"), "utf8")).toBe("api-token");
    expect((await jobs(ids)).every((j) => j.status === "running" && j.providerJobId?.startsWith("tester/frameloop-video#"))).toBe(true);

    await runToEnd(b);
    const done = await jobs(ids);
    expect(done.map((j) => j.status)).toEqual(["succeeded", "succeeded", "succeeded"]);
    const node = await prisma.node.findUniqueOrThrow({ where: { id: done[0]!.nodeId } });
    expect(node.outputKey).toMatch(/\.mp4$/);
    expect((await deps.storage.get(node.outputKey!)).length).toBeGreaterThan(1000);
    expect(await prisma.job.count({ where: { kind: "continuity", nodeId: { in: done.map((j) => j.nodeId) } } })).toBe(3);
    expect(await availableCredits(prisma, userId)).toBe(1000 - 48);
    expect(await createKaggleBudget(redis, 1500, prefix).holder()).toBeNull(); // lock released
    expect(await createKaggleBudget(redis, 1500, prefix).usedThisWeek()).toBeGreaterThanOrEqual(0);
  });

  it("one failed shot does not fail the batch; its credits are released", async () => {
    const before = await availableCredits(prisma, userId);
    const ids = await project(2);
    await runToEnd(batcher("partial"));
    const done = await jobs(ids);
    expect(done.map((j) => j.status)).toEqual(["failed", "succeeded"]);
    expect(done[0]!.error).toContain("out of GPU memory");
    expect(await availableCredits(prisma, userId)).toBe(before - 16);
  });

  it("a crashed kernel fails every shot with the log tail and refunds them", async () => {
    const before = await availableCredits(prisma, userId);
    const ids = await project(2);
    await runToEnd(batcher("error"));
    const done = await jobs(ids);
    expect(done.every((j) => j.status === "failed" && j.error?.includes("CUDA out of memory"))).toBe(true);
    expect(await availableCredits(prisma, userId)).toBe(before);
  });

  it("over the weekly GPU budget, shots wait (waiting_quota) and no run starts", async () => {
    const ids = await project(1);
    await batcher("ok", 0).tick();
    const [job] = await jobs(ids);
    expect(job!.status).toBe("waiting_quota");
    expect(job!.providerJobId).toBeNull();
    await prisma.job.update({ where: { id: job!.id }, data: { status: "failed" } }); // keep later tests clean
  });

  it("a lock left by a worker that died while starting a run is released; a fresh one is not", async () => {
    const budget = createKaggleBudget(redis, 1500, prefix);
    // fresh lock (another worker is starting a run right now): keep it
    await redis.set(`${prefix}:run-lock`, "run-starting", "PX", 13 * 3_600_000);
    const ids = await project(1);
    await batcher("ok").tick();
    expect(await budget.holder()).toBe("run-starting");
    expect((await jobs(ids))[0]!.providerJobId).toBeNull(); // waited
    // the same lock 11 minutes later with no run state: orphan -> released, the shot starts
    await redis.set(`${prefix}:run-lock`, "run-dead", "PX", 13 * 3_600_000 - 11 * 60_000);
    await batcher("ok").tick();
    const [job] = await jobs(ids);
    expect(job!.status).toBe("running");
    expect(job!.providerJobId).not.toContain("run-dead");
  });
});

