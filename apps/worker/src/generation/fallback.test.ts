import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { createPrisma, createStorage, loadEnv } from "@frameloop/db";
import { FixtureTransport, LlmClient } from "@frameloop/llm";
import { KAGGLE_MODEL_ID, ProviderQuotaError, ProviderRegistry, type ProviderAdapter } from "@frameloop/providers";
import type { Job as BullJob } from "bullmq";
import { Redis } from "ioredis";
import pino from "pino";
import type { Deps } from "../deps";
import { handleGeneration } from "./processor";

/** Q8: Modal is the main free video provider; when its credit runs out the shot moves to Kaggle. */
loadEnv();
const prisma = createPrisma();
const redis = new Redis(process.env.REDIS_URL!);
const userId = `fallback-test-${randomUUID()}`;
const registry = new ProviderRegistry("mock");
const broke: ProviderAdapter = {
  id: "modal:ltx2",
  capabilities: { kind: "video", imageRefs: 1 },
  estimateCost: () => 0,
  submit: async () => { throw new ProviderQuotaError("Modal credit used up: insufficient balance"); },
  getStatus: async () => ({ state: "running" }),
};
const kaggleStandIn: ProviderAdapter = { ...broke, id: KAGGLE_MODEL_ID, capabilities: { kind: "video", imageRefs: 1, batch: true } };
registry.register(broke);
registry.register(kaggleStandIn);
const deps: Deps = {
  prisma, redis, storage: createStorage(process.env as never), registry,
  llm: new LlmClient(new FixtureTransport(join(process.cwd(), "../../fixtures/llm"))), logger: pino({ level: "silent" }),
};

beforeAll(async () => { await prisma.user.create({ data: { id: userId, name: "fallback test" } }); });
afterAll(async () => {
  await prisma.project.deleteMany({ where: { userId } });
  await prisma.user.delete({ where: { id: userId } });
  await Promise.all([prisma.$disconnect(), redis.quit()]);
});

describe("Modal -> Kaggle fallback", () => {
  it("Modal credit used up: the shot switches to Kaggle and waits for the batcher (not failed, not waiting a month)", async () => {
    const p = await prisma.project.create({ data: { userId, title: "fallback" } });
    const kf = await prisma.node.create({ data: { projectId: p.id, type: "shot_keyframe", params: { action: "x", camera: "wide" }, provider: "mock", modelId: "mock:image", seed: 1, status: "succeeded", approved: true, outputHash: "h", outputKey: "x.png" } });
    const vid = await prisma.node.create({ data: { projectId: p.id, type: "shot_video", params: { motionPrompt: "x", durationSec: 3 }, provider: "modal", modelId: "modal:ltx2", seed: 2, status: "queued" } });
    await prisma.edge.create({ data: { projectId: p.id, fromNodeId: kf.id, toNodeId: vid.id } });
    await deps.storage.put("x.png", Buffer.from("png"), "image/png");
    const job = await prisma.job.create({ data: { projectId: p.id, nodeId: vid.id, kind: "generation", provider: "modal:ltx2", costEstimate: 0, inputHash: "h", idempotencyKey: randomUUID() } });
    const bull = { data: { jobId: job.id }, attemptsMade: 0, opts: { attempts: 3 }, moveToDelayed: async () => undefined } as unknown as BullJob<{ jobId: string }>;

    await handleGeneration(deps, bull);

    const after = await prisma.job.findUniqueOrThrow({ where: { id: job.id }, include: { node: true } });
    expect(after.status).toBe("queued");
    expect(after.provider).toBe(KAGGLE_MODEL_ID);
    expect(after.node.modelId).toBe(KAGGLE_MODEL_ID);
    expect(after.providerJobId).toBeNull();
    expect(after.error).toMatch(/fell back to Kaggle: Modal credit used up/);
  });
});

/**
 * GPU failure -> living still (2026-11-22, Ridge at Dawn): the still must come out "succeeded" (not stale)
 * and the film's assembly must still accept it; a NETWORK failure on our side never triggers the still.
 */
describe("video GPU failure -> living still", async () => {
  const { PermanentError, TransientError } = await import("@frameloop/providers");
  const { projectHashes } = await import("@frameloop/db");
  const gpuFails: ProviderAdapter = { ...broke, id: "modal:wan22", submit: async () => { throw new PermanentError("GPU job failed: CUDA error"); } };
  const netFails: ProviderAdapter = { ...broke, id: "modal:wan22-net", submit: async () => { throw new TransientError("Modal request failed: fetch failed"); } };
  registry.register(gpuFails);
  registry.register(netFails);

  async function film(modelId: string) {
    const p = await prisma.project.create({ data: { userId, title: "still fallback" } });
    const kf = await prisma.node.create({ data: { projectId: p.id, type: "shot_keyframe", params: { action: "x", camera: "wide" }, provider: "mock", modelId: "mock:image", seed: 1, status: "succeeded", approved: true, outputHash: "h", outputKey: "x.png" } });
    const vid = await prisma.node.create({ data: { projectId: p.id, type: "shot_video", params: { motionPrompt: "x", durationSec: 3 }, provider: "modal", modelId, seed: 2, status: "queued" } });
    const fin = await prisma.node.create({ data: { projectId: p.id, type: "final_film", params: { shotOrder: [vid.id] }, provider: "ffmpeg", modelId: "ffmpeg:concat", seed: 3, status: "queued" } });
    await prisma.edge.createMany({ data: [{ projectId: p.id, fromNodeId: kf.id, toNodeId: vid.id }, { projectId: p.id, fromNodeId: vid.id, toNodeId: fin.id }] });
    const { hashes } = await projectHashes(prisma as never, p.id);
    const job = await prisma.job.create({ data: { projectId: p.id, nodeId: vid.id, kind: "generation", provider: modelId, costEstimate: 0, inputHash: hashes.get(vid.id)!, idempotencyKey: randomUUID() } });
    const asm = await prisma.job.create({ data: { projectId: p.id, nodeId: fin.id, kind: "assembly", provider: "ffmpeg", costEstimate: 0, inputHash: hashes.get(fin.id)!, idempotencyKey: randomUUID() } });
    return { p, vid, fin, job, asm };
  }
  const lastAttempt = (jobId: string) => ({ data: { jobId }, attemptsMade: 2, opts: { attempts: 3 }, moveToDelayed: async () => undefined } as unknown as BullJob<{ jobId: string }>);

  it("the GPU reported a failure: the shot becomes a still, and its job and the film's assembly expect the NEW hashes", async () => {
    const f = await film("modal:wan22");
    await handleGeneration(deps, lastAttempt(f.job.id)).catch(() => undefined); // DelayedError: requeued
    const after = await prisma.job.findUniqueOrThrow({ where: { id: f.job.id }, include: { node: true } });
    expect(after.node.modelId).toBe("still:ffmpeg");
    expect(after.status).toBe("queued");
    const { hashes } = await projectHashes(prisma as never, f.p.id);
    expect(after.inputHash).toBe(hashes.get(f.vid.id));
    expect((await prisma.job.findUniqueOrThrow({ where: { id: f.asm.id } })).inputHash).toBe(hashes.get(f.fin.id));
  });

  it("a network failure on our side is NOT a GPU failure: no still, the shot fails and can be retried", async () => {
    const f = await film("modal:wan22-net");
    await handleGeneration(deps, lastAttempt(f.job.id)).catch(() => undefined);
    const after = await prisma.job.findUniqueOrThrow({ where: { id: f.job.id }, include: { node: true } });
    expect(after.node.modelId).toBe("modal:wan22-net");
    expect(after.status).toBe("failed");
  });
});
