import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { createPrisma, createStorage, loadEnv } from "@frameloop/db";
import { FixtureTransport, LlmClient, QuotaExceededError, type LlmTransport } from "@frameloop/llm";
import { ProviderRegistry } from "@frameloop/providers";
import type { Job as BullJob } from "bullmq";
import { Redis } from "ioredis";
import pino from "pino";
import type { Deps } from "../deps";
import { judgeShot } from "../continuity/judge";
import { handleGeneration } from "./processor";

/** The judge quota chain at the worker (2026-11-22): a judge that is out pauses the job; every verdict says who judged. */
loadEnv();
process.env.KEYFRAME_GATE = "1";
const prisma = createPrisma();
const redis = new Redis(process.env.REDIS_URL!);
const userId = `judge-quota-test-${randomUUID()}`;
const fixtures = new FixtureTransport(join(process.cwd(), "../../fixtures/llm"));
beforeAll(async () => { await prisma.user.create({ data: { id: userId, name: "judge quota test" } }); });
afterAll(async () => {
  await prisma.project.deleteMany({ where: { userId } });
  await prisma.user.delete({ where: { id: userId } });
  await Promise.all([prisma.$disconnect(), redis.quit()]);
});

describe("judge quota at the worker", () => {
  it("every judge model out (e.g. the Claude judge cap hit): the keyframe job PAUSES until the earliest reset, never fails, never switches the image model", async () => {
    const resumeInMs = 3 * 3600_000;
    const allOut: LlmTransport = { name: "chain", complete: async () => { throw new QuotaExceededError("waiting for judge quota: flash, flash-lite, claude-sonnet-5-5 are all out", resumeInMs); } };
    const deps: Deps = { prisma, redis, storage: createStorage(process.env as never), registry: new ProviderRegistry("mock"), llm: new LlmClient(allOut), logger: pino({ level: "silent" }) };
    const p = await prisma.project.create({ data: { userId, title: "judge quota" } });
    const kf = await prisma.node.create({ data: { projectId: p.id, type: "shot_keyframe", params: { action: "x", camera: "wide", firstFrame: "Wide shot.", people: 0 }, provider: "mock", modelId: "mock:image", seed: 1, status: "queued" } });
    const job = await prisma.job.create({ data: { projectId: p.id, nodeId: kf.id, kind: "generation", provider: "mock:image", costEstimate: 0, inputHash: "h", idempotencyKey: randomUUID() } });
    let delayedTo = 0;
    const bull = { data: { jobId: job.id }, attemptsMade: 0, opts: { attempts: 3 }, moveToDelayed: async (t: number) => { delayedTo = t; } } as unknown as BullJob<{ jobId: string }>;
    await handleGeneration(deps, bull).catch(() => undefined); // DelayedError
    const after = await prisma.job.findUniqueOrThrow({ where: { id: job.id }, include: { node: true } });
    expect(after.status).toBe("waiting_quota");
    expect(after.error).toMatch(/waiting for judge quota/);
    expect(after.node.modelId).toBe("mock:image"); // no Kaggle / Cloudflare switch: the judge is out, not the image model
    expect(Math.abs(delayedTo - (Date.now() + resumeInMs))).toBeLessThan(60_000); // resumeAt = the chain's earliest reset
  });

  it("every verdict records which model judged it (flash / flash-lite / sonnet)", async () => {
    for (const model of ["gemini-3.5-flash", "gemini-3.5-flash-lite", "claude-sonnet-5-5"]) {
      const asModel: LlmTransport = { name: model, complete: async (r) => ({ ...(await fixtures.complete(r)), model }) };
      const v = await judgeShot(new LlmClient(asModel), { frames: [Buffer.from("png")], sheets: [], characters: [], action: "a wide shot" });
      expect(v.model).toBe(model);
    }
  });
});
