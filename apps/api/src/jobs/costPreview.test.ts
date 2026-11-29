import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { createPrisma, DEV_USER_ID, loadEnv, projectHashes } from "@frameloop/db";
import { ProviderRegistry, type GenInput } from "@frameloop/providers";
import type { PrismaService } from "../prisma.service";
import { GraphService } from "../graph/graph.service";
import { JobsService } from "./jobs.service";
import { actionPrice, batchOverheadUsd, etaFromHistory, generateSelection } from "./preview";

/**
 * Price before spend: GET /projects/:id/cost-preview prices Animate, Remake and Regenerate by running each button's own
 * job-creating path dry in a rolled-back transaction. DB only, mock registry with a fixed test price ($0, nothing paid).
 * Fictional film.
 */
loadEnv();

describe("preview helpers (pure)", () => {
  it("generateSelection matches generateProject's scopes", () => {
    const all = generateSelection("all"), images = generateSelection("images"), stale = generateSelection("stale");
    expect(all({ status: "failed", type: "shot_video" })).toBe(true);
    expect(all({ status: "succeeded", type: "shot_video" })).toBe(false);
    expect(images({ status: "idle", type: "shot_keyframe" })).toBe(true);
    expect(images({ status: "idle", type: "shot_video" })).toBe(false);
    expect(images({ status: "idle", type: "final_film" })).toBe(false);
    expect(stale({ status: "idle", type: "shot_keyframe" })).toBe(false);
    expect(stale({ status: "stale", type: "shot_keyframe" })).toBe(true);
  });

  it("adds one Modal cold start per batch with Modal clips, nothing for fal or living stills", () => {
    expect(batchOverheadUsd([{ type: "shot_video", modelId: "fal:mix" }])).toBe(0);
    expect(batchOverheadUsd([{ type: "shot_video", modelId: "still:ffmpeg" }])).toBe(0);
    expect(batchOverheadUsd([{ type: "shot_keyframe", modelId: "modal:wan22" }])).toBe(0);
    const one = batchOverheadUsd([{ type: "shot_video", modelId: "modal:wan22" }]);
    expect(one).toBeGreaterThan(0);
    expect(batchOverheadUsd([{ type: "shot_video", modelId: "modal:wan22" }, { type: "shot_video", modelId: "modal:wan22" }])).toBe(one);
  });

  it("actionPrice: job estimates + overhead; counts jobs and real clips", () => {
    expect(actionPrice({ estimatedUsd: 1.25, jobIds: ["a", "b", "c"], started: [{ type: "shot_video", modelId: "fal:mix" }, { type: "shot_video", modelId: "still:ffmpeg" }, { type: "final_film", modelId: "ffmpeg" }] }))
      .toEqual({ usd: 1.25, jobs: 3, videos: 1 });
  });

  it("an ETA is shown only from our own past runs", () => {
    expect(etaFromHistory({ minutes: 7, basis: "history" })).toBe(7);
    expect(etaFromHistory({ minutes: 7, basis: "default" })).toBeNull();
    expect(etaFromHistory(null)).toBeNull();
  });
});

const prisma = createPrisma();
const db = { db: prisma } as PrismaService;
const registry = new ProviderRegistry("mock");
const jobs = new JobsService(db, registry);
const graph = new GraphService(db);
const user = DEV_USER_ID;
const RUN = Date.now();
const projects: string[] = [];
let projectId = "";
const ids: Record<string, string> = {};

/** fixed test prices on the mock adapters: $0.50 per clip, $0.04 per image */
const VIDEO_USD = 0.5;
function priceMocks(modelIds: string[]) {
  for (const m of new Set(modelIds)) {
    if (!registry.has(m)) continue;
    const a = registry.get(m);
    Object.assign(a, { estimateUsd: (i: GenInput) => (i.nodeType === "shot_video" ? VIDEO_USD : 0.04) });
  }
}
const snapshot = async () => ({
  jobs: await prisma.job.count({ where: { projectId } }),
  holds: await prisma.creditEntry.count({ where: { userId: user } }),
  nodes: (await prisma.node.findMany({ where: { projectId }, orderBy: { id: "asc" }, select: { id: true, status: true, seed: true } })),
});
async function succeed(name: string, approved?: boolean) {
  const { hashes } = await projectHashes(prisma, projectId);
  await prisma.node.update({ where: { id: ids[name]! }, data: { status: "succeeded", outputKey: `fake/${name}-${randomUUID()}`, outputHash: hashes.get(ids[name]!)!, ...(approved !== undefined ? { approved } : {}) } });
}

beforeAll(async () => {
  await prisma.user.upsert({ where: { id: user }, update: {}, create: { id: user, name: "Dev User" } });
  await prisma.creditEntry.upsert({ where: { idempotencyKey: `test-grant-costpreview-${RUN}` }, update: {}, create: { userId: user, type: "grant", amount: 10_000, idempotencyKey: `test-grant-costpreview-${RUN}` } });
});
beforeEach(async () => {
  projectId = (await graph.createProject(user, "cost preview test")).id;
  projects.push(projectId);
  for (const n of ["1", "2"]) {
    ids[`kf${n}`] = (await graph.addNode(user, projectId, { type: "shot_keyframe", params: { action: `Tova crosses the bridge, beat ${n}`, camera: "wide" } })).id;
    ids[n] = (await graph.addNode(user, projectId, { type: "shot_video", params: { motionPrompt: `she walks on ${n}`, durationSec: 4 } })).id;
    await graph.addEdge(user, { fromNodeId: ids[`kf${n}`]!, toNodeId: ids[n]! });
  }
  ids.film = (await graph.addNode(user, projectId, { type: "final_film", params: {} })).id;
  for (const n of ["1", "2"]) await graph.addEdge(user, { fromNodeId: ids[n]!, toNodeId: ids.film! });
  priceMocks((await prisma.node.findMany({ where: { projectId } })).map((n) => n.modelId));
  await succeed("kf1", true);
  await succeed("kf2");
});
afterAll(async () => {
  await prisma.project.deleteMany({ where: { id: { in: projects } } });
  await prisma.$disconnect();
});

describe("GET /projects/:id/cost-preview: a price for every money button, before it is pressed", () => {
  it("Animate: only the approved shot's clip (the film waits); nothing is saved, queued or held", async () => {
    const before = await snapshot();
    const p = await jobs.costPreview(user, projectId);
    expect(p.animate).toEqual({ usd: VIDEO_USD, jobs: 1, videos: 1 });
    expect(await snapshot()).toEqual(before);
  });

  it("Animate: no keyframe approved = no price (the button is off)", async () => {
    await prisma.node.update({ where: { id: ids.kf1! }, data: { approved: null } });
    expect((await jobs.costPreview(user, projectId)).animate).toBeNull();
  });

  it("Animate's price equals what pressing Animate puts on its jobs (the same estimate the budget gate counts)", async () => {
    await succeed("kf2", true);
    const p = await jobs.costPreview(user, projectId);
    expect(p.animate).toEqual({ usd: 2 * VIDEO_USD, jobs: 3, videos: 2 }); // 2 clips + the film ($0)
    const real = await jobs.animateApproved(user, projectId, randomUUID());
    const made = await prisma.job.findMany({ where: { id: { in: real.jobIds } } });
    expect(made.reduce((t, j) => t + Number(j.estimateUsd), 0)).toBeCloseTo(p.animate!.usd, 4);
    expect(made).toHaveLength(p.animate!.jobs);
  });

  it("Remake: every clip again + the film; null before any shot video exists; seeds unchanged by the preview", async () => {
    await succeed("kf2", true);
    await succeed("1"); await succeed("2"); await succeed("film");
    const before = await snapshot();
    const p = await jobs.costPreview(user, projectId);
    expect(p.remake).toEqual({ usd: 2 * VIDEO_USD, jobs: 3, videos: 2 });
    expect(p.animate).toEqual({ usd: 0, jobs: 0, videos: 0 }); // everything is current: Animate reuses it
    expect(await snapshot()).toEqual(before);

    await prisma.node.deleteMany({ where: { projectId, type: "shot_video" } });
    expect((await jobs.costPreview(user, projectId)).remake).toBeNull();
  });

  it("Regenerate: the failed clip (and the film it feeds), at the clip's price", async () => {
    await succeed("kf2", true);
    await succeed("2"); await succeed("film");
    await prisma.node.update({ where: { id: ids["1"]! }, data: { status: "failed" } });
    const p = await jobs.costPreview(user, projectId);
    expect(p.regenerate.videos).toBe(1);
    expect(p.regenerate.usd).toBeCloseTo(VIDEO_USD, 4);
  });

  it("progress: spend so far from the job records (done at cost, in flight at estimate), counts, no invented ETA", async () => {
    const { hashes } = await projectHashes(prisma, projectId);
    const job = (nodeId: string, status: string, estimateUsd: number, costUsd?: number) => prisma.job.create({ data: { projectId, nodeId, kind: "generation", status, provider: "mock", costEstimate: 0, estimateUsd, ...(costUsd !== undefined ? { costUsd } : {}), inputHash: hashes.get(nodeId)!, idempotencyKey: randomUUID() } });
    await job(ids.kf1!, "succeeded", 0.04, 0.03);
    await job(ids.kf2!, "succeeded", 0.04);
    await job(ids["1"]!, "running", 0.5);
    await job(ids["2"]!, "failed", 0.5, 0);
    await prisma.node.update({ where: { id: ids["1"]! }, data: { status: "running" } });
    const p = (await jobs.costPreview(user, projectId)).progress;
    expect(p.spentDoneUsd).toBeCloseTo(0.07, 4);
    expect(p.inFlightUsd).toBeCloseTo(0.5, 4);
    expect(p.frames).toEqual({ done: 2, total: 2 });
    expect(p.clips).toEqual({ done: 0, total: 2 });
    expect(p.etaMinutes).toBeNull(); // mock mode: no past runs to go on
  });
});
