import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { captureCredits, createPrisma, DEV_USER_ID, holdCredits, loadEnv, releaseCredits } from "@frameloop/db";
import type { PrismaService } from "../prisma.service";
import type { StorageService } from "../storage.service";
import { filmFinish, ReportService } from "./report.service";

/**
 * Report numbers from a hand-made history:
 *  SH1: video generated twice (fixed once), now green          -> accepted
 *  SH2: first video attempt failed (released), then generated, amber -> accepted
 * videoGenerations = 3 successful, accepted = 2 -> (3 - 2) / 2 = 0.5
 */
loadEnv();
const RUN = Date.now(); // a fresh credit grant per run (a once-only grant ran dry over many runs)
const prisma = createPrisma();
const storage = { storage: { presignedUrl: async (k: string) => `http://minio/${k}` } } as unknown as StorageService;
const reports = new ReportService({ db: prisma } as PrismaService, storage);
const user = DEV_USER_ID;
let projectId = "";

async function node(type: "shot_keyframe" | "shot_video" | "final_film", params: object, outputHash: string | null = null) {
  return prisma.node.create({ data: { projectId, type, params, provider: "mock", modelId: "mock", seed: 1, status: "succeeded", outputHash } });
}
async function job(nodeId: string, outcome: "capture" | "release", amount: number, inputHash = "h") {
  const j = await prisma.job.create({
    data: { projectId, nodeId, kind: "generation", provider: "mock", costEstimate: amount, inputHash, idempotencyKey: randomUUID(), status: outcome === "capture" ? "succeeded" : "failed", attempts: outcome === "release" ? 3 : 1 },
  });
  await prisma.$transaction(async (tx) => {
    await holdCredits(tx, { userId: user, jobId: j.id, amount });
    if (outcome === "capture") await captureCredits(tx, { jobId: j.id, amount });
    else await releaseCredits(tx, { jobId: j.id });
  });
  return j;
}
async function verdict(nodeId: string, jobInputHash: string, score: "green" | "amber" | "red") {
  const j = await prisma.job.create({ data: { projectId, nodeId, kind: "continuity", provider: "fixture", costEstimate: 0, inputHash: jobInputHash, idempotencyKey: randomUUID(), status: "succeeded" } });
  await prisma.continuityResult.create({ data: { nodeId, jobId: j.id, cacheKey: randomUUID(), score, sameFace: score === "red" ? 4 : 8.5, outfitMatches: true, settingConsistent: true, reason: score, framesKeys: [] } });
}

beforeAll(async () => {
  await prisma.user.upsert({ where: { id: user }, update: {}, create: { id: user, name: "Dev User" } });
  await prisma.creditEntry.upsert({ where: { idempotencyKey: `test-grant-report-${RUN}` }, update: {}, create: { userId: user, type: "grant", amount: 10_000, idempotencyKey: `test-grant-report-${RUN}` } }); // fresh per run
  projectId = (await prisma.project.create({ data: { userId: user, title: "report test" } })).id;

  const kf1 = await node("shot_keyframe", { action: "first", camera: "wide" });
  const v1 = await node("shot_video", { motionPrompt: "a", durationSec: 3 }, "v1-new");
  const kf2 = await node("shot_keyframe", { action: "second", camera: "close" });
  const v2 = await node("shot_video", { motionPrompt: "b", durationSec: 4 }, "v2");
  const film = await node("final_film", { shotOrder: [v2.id, v1.id] });
  await prisma.edge.createMany({ data: [
    { projectId, fromNodeId: kf1.id, toNodeId: v1.id }, { projectId, fromNodeId: kf2.id, toNodeId: v2.id },
    { projectId, fromNodeId: v1.id, toNodeId: film.id }, { projectId, fromNodeId: v2.id, toNodeId: film.id },
  ] });

  await job(kf1.id, "capture", 5);
  await job(v1.id, "capture", 12, "v1-old");
  await verdict(v1.id, "v1-old", "red");
  await job(kf1.id, "capture", 5);
  await job(v1.id, "capture", 12, "v1-new");
  await verdict(v1.id, "v1-new", "green");

  await job(kf2.id, "capture", 5);
  await job(v2.id, "release", 16, "v2");
  await job(v2.id, "capture", 16, "v2");
  await verdict(v2.id, "v2", "amber");
  await prisma.llmCall.createMany({ data: [
    { projectId, purpose: "continuity", model: "fixture", inputTokens: 100, outputTokens: 20, costUsd: 0, ok: true },
    { projectId, purpose: "fixplan", model: "fixture", inputTokens: 50, outputTokens: 30, costUsd: 0, ok: false },
  ] });
});

afterAll(async () => {
  await prisma.project.delete({ where: { id: projectId } });
  await prisma.$disconnect();
});

describe("run report", () => {
  it("lists shots in film order with attempts and verdicts", async () => {
    const r = await reports.build(user, projectId);
    expect(r.shots.map((s) => s.action)).toEqual(["second", "first"]); // shotOrder puts v2 first
    const first = r.shots[1]!;
    expect(first.videoAttempts).toHaveLength(2);
    expect(first.verdicts.map((v) => v.score)).toEqual(["green", "red"]);
    expect(first.current?.score).toBe("green");
    expect(r.shots[0]!.videoAttempts.map((a) => [a.status, a.credits])).toEqual([["failed", 0], ["succeeded", 16]]);
  });

  it("computes totals and regenerations per accepted shot", async () => {
    const { totals } = await reports.build(user, projectId);
    expect(totals).toMatchObject({ shots: 2, acceptedShots: 2, videoGenerations: 3, regenerationsPerAcceptedShot: 0.5 });
    expect(totals.credits).toEqual({ charged: 5 + 12 + 5 + 12 + 5 + 16, released: 16, held: 0 });
    expect(totals.jobs).toMatchObject({ failed: 1, retries: 2 });
    expect(totals.llm).toMatchObject({ calls: 2, failedCalls: 1, byPurpose: { continuity: 1, fixplan: 1 } });
  });
});

describe("film finishing record (PHASE 2a)", () => {
  const take = (outputKey: string, finish?: object) => ({ kind: "assembly" as const, outputKey, request: finish ? { finish } : {} });
  it("reads the record of the take the film node holds, never another take's", () => {
    const jobs = [take("films/old.mp4", { applied: false, reason: "timed out" }), take("films/new.mp4", { applied: true, rawKey: "films/new.raw.mp4" })];
    expect(filmFinish(jobs, "films/new.mp4")).toEqual({ applied: true, reason: null }); // the raw key is not exposed
    expect(filmFinish(jobs, "films/old.mp4")).toEqual({ applied: false, reason: "timed out" });
  });
  it("finishing off for that take, or no film yet: null", () => {
    expect(filmFinish([take("films/a.mp4")], "films/a.mp4")).toBeNull();
    expect(filmFinish([take("films/a.mp4", { applied: true })], null)).toBeNull();
  });
  it("the report's film carries it", async () => {
    const film = await prisma.node.findFirstOrThrow({ where: { projectId, type: "final_film" } });
    const key = `projects/${projectId}/nodes/${film.id}/finished.mp4`;
    await prisma.node.update({ where: { id: film.id }, data: { outputKey: key } });
    await prisma.job.create({ data: { projectId, nodeId: film.id, kind: "assembly", provider: "ffmpeg", costEstimate: 0, inputHash: "f", idempotencyKey: randomUUID(), status: "succeeded", outputKey: key,
      request: { finish: { applied: false, provider: "modal-finish", reason: "finisher returned 500" } } } });
    const r = await reports.build(user, projectId);
    expect(r.film).toMatchObject({ nodeId: film.id, url: `http://minio/${key}`, finish: { applied: false, reason: "finisher returned 500" } });
  });
});
