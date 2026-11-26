import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { createPrisma, DEV_USER_ID, loadEnv, projectHashes } from "@frameloop/db";
import { ProviderRegistry } from "@frameloop/providers";
import type { PrismaService } from "../prisma.service";
import { GraphService } from "../graph/graph.service";
import { JobsService } from "./jobs.service";

/**
 * Leftovers L1 (GAPS #2, last-frame chaining): a retake (or a newly picked take) of shot N never leaves shot N+1 on a
 * frame from N's take that is no longer used. Shots 1 -> 2 -> 3 are chained (each clip's job records chainedFrame
 * {fromNodeId, fromJobId, use}). DB only: no worker, no provider ($0, mock registry). Fictional film.
 */
loadEnv();
const RUN = Date.now();
const prisma = createPrisma();
const db = { db: prisma } as PrismaService;
const jobs = new JobsService(db, new ProviderRegistry("mock"));
const graph = new GraphService(db);
const user = DEV_USER_ID;
const projects: string[] = [];

let projectId = "";
const ids: Record<string, string> = {};
const takeOf: Record<string, string> = {}; // node name -> its current take (job id)

type Chain = { node: string; take: string };
const chainRecord = (c: Chain) => ({ chainedFrame: { fromShotId: `s${c.node}`, fromNodeId: ids[c.node], fromJobId: c.take, source: "seedance return_last_frame", use: "start image" } });

/** A finished take of a shot (as the worker leaves it), optionally chained to a take of another shot. */
async function finish(name: string, chainedFrom?: Chain) {
  const { hashes } = await projectHashes(prisma, projectId);
  const id = ids[name]!;
  const node = await prisma.node.findUniqueOrThrow({ where: { id } });
  const outputKey = `fake/${id}/${randomUUID()}.mp4`;
  const request = { seed: node.seed, ...(chainedFrom ? chainRecord(chainedFrom) : {}) };
  const job = await prisma.job.create({ data: { projectId, nodeId: id, kind: "generation", status: "succeeded", provider: "mock", costEstimate: 0, inputHash: hashes.get(id)!, idempotencyKey: randomUUID(), outputKey, request, finishedAt: new Date() } });
  await prisma.node.update({ where: { id }, data: { status: "succeeded", outputKey, outputHash: hashes.get(id)! } });
  takeOf[name] = job.id;
  return job.id;
}

/** The worker finishing a queued job (as completeJob does), with the chain record the worker would write. */
async function complete(jobId: string, chainedFrom?: Chain) {
  const j = await prisma.job.findUniqueOrThrow({ where: { id: jobId } });
  const outputKey = `fake/${j.nodeId}/${jobId}.mp4`;
  const seed = (await prisma.node.findUniqueOrThrow({ where: { id: j.nodeId } })).seed;
  const request = { ...((j.request as object | null) ?? {}), seed, ...(chainedFrom ? chainRecord(chainedFrom) : {}) };
  await prisma.job.update({ where: { id: jobId }, data: { status: "succeeded", outputKey, request, finishedAt: new Date() } });
  await prisma.outbox.deleteMany({ where: { jobId } });
  await prisma.node.update({ where: { id: j.nodeId }, data: { status: "succeeded", outputKey, outputHash: j.inputHash } });
}

beforeAll(async () => {
  await prisma.user.upsert({ where: { id: user }, update: {}, create: { id: user, name: "Dev User" } });
  await prisma.creditEntry.upsert({ where: { idempotencyKey: `test-grant-rechain-${RUN}` }, update: {}, create: { userId: user, type: "grant", amount: 10_000, idempotencyKey: `test-grant-rechain-${RUN}` } });
});
beforeEach(async () => {
  projectId = (await graph.createProject(user, "rechain test")).id;
  projects.push(projectId);
  for (const n of ["1", "2", "3"]) {
    ids[`kf${n}`] = (await graph.addNode(user, projectId, { type: "shot_keyframe", params: { action: `Mira, beat ${n}`, camera: "medium" } })).id;
    ids[n] = (await graph.addNode(user, projectId, { type: "shot_video", params: { motionPrompt: `she keeps moving ${n}`, durationSec: 4 } })).id;
    await prisma.node.update({ where: { id: ids[n]! }, data: { planKey: `s${n}` } });
    await graph.addEdge(user, { fromNodeId: ids[`kf${n}`]!, toNodeId: ids[n]! });
  }
  ids.film = (await graph.addNode(user, projectId, { type: "final_film", params: {} })).id;
  for (const n of ["1", "2", "3"]) await graph.addEdge(user, { fromNodeId: ids[n]!, toNodeId: ids.film! });
  const { hashes } = await projectHashes(prisma, projectId);
  for (const n of ["1", "2", "3"]) await prisma.node.update({ where: { id: ids[`kf${n}`]! }, data: { status: "succeeded", approved: true, outputKey: `fake/kf${n}.png`, outputHash: hashes.get(ids[`kf${n}`]!)! } });
  await finish("1");
  await finish("2", { node: "1", take: takeOf["1"]! });
  await finish("3", { node: "2", take: takeOf["2"]! });
  await prisma.node.update({ where: { id: ids.film! }, data: { status: "succeeded", outputKey: "fake/film.mp4", outputHash: (await projectHashes(prisma, projectId)).hashes.get(ids.film!)! } });
});
afterAll(async () => {
  await prisma.project.deleteMany({ where: { id: { in: projects } } });
  await prisma.$disconnect();
});

const jobOf = (jobId: string) => prisma.job.findUniqueOrThrow({ where: { id: jobId } });
const otherTakeOf1 = async (outputKey: string) => prisma.job.create({ data: {
  projectId, nodeId: ids["1"]!, kind: "generation", status: "succeeded", provider: "mock", costEstimate: 0,
  inputHash: (await projectHashes(prisma, projectId)).hashes.get(ids["1"]!)!, idempotencyKey: randomUUID(), outputKey,
  request: { seed: (await prisma.node.findUniqueOrThrow({ where: { id: ids["1"]! } })).seed }, finishedAt: new Date(Date.now() - 5000),
} });

describe("Leftovers L1: last-frame chaining follows retakes and picks", () => {
  it("Retake clip of shot 1 re-makes shot 2 (chained to the old take) and, in turn, shot 3; recorded on each job", async () => {
    const old1 = takeOf["1"]!, old2 = takeOf["2"]!;
    const takes = await jobs.clipTakes(user, ids["1"]!);
    expect(takes.chainedFollowers?.map((f) => f.shotId)).toEqual(["s2"]);
    expect(takes.estimate.followersUsd).toBe(0); // mock models are free
    const res = await jobs.retakeClip(user, ids["1"]!, randomUUID());
    const made = await Promise.all(res.jobIds.map(jobOf));
    expect(made.map((j) => j.nodeId)).toEqual([ids["1"], ids["2"], ids["3"]]);
    // the followers keep their seed and hash (same recipe); the new frame comes at job time (the worker waits for shot 1)
    const f2 = made[1]!, f3 = made[2]!;
    expect(f2.request).toMatchObject({ rechain: { after: "retake", ofShotId: "s1", ofNodeId: ids["1"], staleFromJobId: old1 } });
    expect(f3.request).toMatchObject({ rechain: { after: "retake", ofShotId: "s2", ofNodeId: ids["2"], staleFromJobId: old2 } });
    expect(f2.inputHash).toBe((await projectHashes(prisma, projectId)).hashes.get(ids["2"]!));
    expect((res as { rechained?: { followers: unknown[] } }).rechained?.followers).toHaveLength(2);
  });

  it("a follower already being made is not queued twice (it reads the take current when it starts): said in skipped", async () => {
    await prisma.job.create({ data: { projectId, nodeId: ids["2"]!, kind: "generation", status: "queued", provider: "mock", costEstimate: 0, inputHash: "x", idempotencyKey: randomUUID() } });
    const res = await jobs.retakeClip(user, ids["1"]!, randomUUID());
    expect((await Promise.all(res.jobIds.map(jobOf))).map((j) => j.nodeId)).toEqual([ids["1"]]);
    expect(res.skipped).toEqual([expect.objectContaining({ nodeId: ids["2"], reason: expect.stringMatching(/continues shot s1.*being made right now/) })]);
  });

  it("a follower whose keyframe is no longer approved is not re-made, and says so (never silent)", async () => {
    await prisma.node.update({ where: { id: ids.kf2! }, data: { approved: null } });
    const res = await jobs.retakeClip(user, ids["1"]!, randomUUID());
    expect((await Promise.all(res.jobIds.map(jobOf))).map((j) => j.nodeId)).toEqual([ids["1"]]);
    expect(res.skipped[0]).toMatchObject({ nodeId: ids["2"], reason: expect.stringMatching(/can't be re-made now.*old take's frame/) });
  });

  it("pick: picking shot 1's old take back switches shots 2 and 3 to their takes made from it ($0, no new clip)", async () => {
    const t0 = { 1: takeOf["1"]!, 2: takeOf["2"]!, 3: takeOf["3"]! };
    const res = await jobs.retakeClip(user, ids["1"]!, randomUUID());
    const [r1, r2, r3] = res.jobIds;
    await complete(r1!);
    await complete(r2!, { node: "1", take: r1! });
    await complete(r3!, { node: "2", take: r2! });
    const pick = await jobs.pickTake(user, ids["1"]!, t0[1], randomUUID());
    const chained = (pick as { chained?: { switched: { nodeId: string; toJobId: string }[]; jobIds: string[] } }).chained!;
    expect(chained.switched).toEqual([{ nodeId: ids["2"], shotId: "s2", toJobId: t0[2] }, { nodeId: ids["3"], shotId: "s3", toJobId: t0[3] }]);
    expect(chained.jobIds).toEqual([]);
    const n2 = await prisma.node.findUniqueOrThrow({ where: { id: ids["2"]! } });
    expect([n2.status, n2.outputKey]).toEqual(["succeeded", (await jobOf(t0[2])).outputKey]);
    // pick the new take again: the followers switch back to the takes made from it
    const again = await jobs.pickTake(user, ids["1"]!, r1!, randomUUID());
    expect((again as { chained?: { switched: { toJobId: string }[] } }).chained!.switched.map((s) => s.toJobId)).toEqual([r2, r3]);
  });

  it("pick with no follower take from it: the followers are re-made from the picked take (recorded); the film assembles again", async () => {
    // a take of shot 1 nothing continued from yet (e.g. a best-of other take: same recipe, another clip)
    const other = await otherTakeOf1("fake/other.mp4");
    const pick = await jobs.pickTake(user, ids["1"]!, other.id, randomUUID());
    const chained = (pick as { chained?: { jobIds: string[]; remade: { nodeId: string }[] } }).chained!;
    expect(chained.remade.map((r) => r.nodeId)).toEqual([ids["2"], ids["3"]]);
    const made = await Promise.all(chained.jobIds.map(jobOf));
    expect(made[0]!.request).toMatchObject({ rechain: { after: "pick", ofShotId: "s1", staleFromJobId: takeOf["1"] } });
    // the film's recipe did not change, but a continuing clip did: it is assembled again (after those clips)
    expect(pick.filmQueued).toBe(true);
    expect(await prisma.job.count({ where: { nodeId: ids.film!, status: "queued" } })).toBe(1);
  });

  it("pick while a continuing shot is still being made: 409", async () => {
    const other = await otherTakeOf1("fake/other2.mp4");
    await prisma.job.create({ data: { projectId, nodeId: ids["2"]!, kind: "generation", status: "running", provider: "mock", costEstimate: 0, inputHash: "x", idempotencyKey: randomUUID() } });
    await expect(jobs.pickTake(user, ids["1"]!, other.id, randomUUID())).rejects.toMatchObject({ status: 409 });
  });

  it("a shot nobody continued from: a retake re-makes only itself (no follower record)", async () => {
    const res = await jobs.retakeClip(user, ids["3"]!, randomUUID());
    expect((await Promise.all(res.jobIds.map(jobOf))).map((j) => j.nodeId)).toEqual([ids["3"]]);
    expect((res as { rechained?: unknown }).rechained).toBeUndefined();
  });
});
