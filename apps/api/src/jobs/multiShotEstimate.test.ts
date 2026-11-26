import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { createPrisma, DEV_USER_ID, loadEnv, projectHashes, type Node } from "@frameloop/db";
import { klingUsd, ProviderRegistry } from "@frameloop/providers";
import { resolveSpec, ShotListSchema } from "@frameloop/shared";
import type { PrismaService } from "../prisma.service";
import { GraphService } from "../graph/graph.service";
import { JobsService } from "./jobs.service";
import { groupJobEstimate } from "./multiShotEstimate";

/**
 * Leftovers L1 (gap #10, MULTI_SHOT=1): the per-job estimate at job creation prices a multi-shot group as ONE call, so the
 * FILM_BUDGET_USD admission is not over-conservative. Fake fal registry (no network, $0). Fictional people only.
 */
loadEnv();
const KLING = "fal-ai/kling-video/v3/pro/image-to-video";
const registry = new ProviderRegistry("free", { paid: { fal: { key: "test-key", fetchFn: (async () => new Response("{}")) as unknown as typeof fetch }, draftModel: "bytedance/seedance-2.0/fast/image-to-video", finalModel: "bytedance/seedance-2.0/image-to-video", openai: { apiKey: "", model: "gpt-image-2", quality: "medium" } } });
const looks = { face: "f", hair: "h", build: "b", outfit: "o", footwear: "w" };
const plan = ShotListSchema.parse({
  title: "Tea", characters: [{ id: "c1", name: "Mira", description: "A fictional woman.", appearance: looks }], subjects: [],
  locations: [{ id: "l1", name: "Kitchen", description: "A small kitchen." }, { id: "l2", name: "Street", description: "A street." }],
  beats: [{ id: "b1", kind: "hook", text: "x", importance: 1 }],
  shots: [
    { id: "s1", order: 1, beatId: "b1", characterIds: ["c1"], locationId: "l1", camera: "medium", firstFrame: "Mira at the stove.", action: "Mira lifts the kettle.", durationSec: 3 },
    { id: "s2", order: 2, beatId: "b1", characterIds: ["c1"], locationId: "l1", camera: "close", firstFrame: "The mug.", action: "Mira pours the water into the mug.", durationSec: 4, continues: true },
    { id: "s3", order: 3, beatId: "b1", characterIds: ["c1"], locationId: "l2", camera: "wide", firstFrame: "The street.", action: "Mira walks out.", durationSec: 4 },
  ],
  specVersion: 2,
});
const ON = { MULTI_SHOT: "1" };

/** Just enough of a transaction for groupJobEstimate. */
function fakeTx(nodes: Node[], succeeded: string[] = []) {
  return {
    quickstartSession: { findFirst: async () => ({ plan }) },
    node: { findMany: async () => nodes },
    job: { count: async ({ where }: { where: { nodeId: string } }) => (succeeded.includes(where.nodeId) ? 1 : 0) },
  } as never;
}
const video = (i: number, over: Partial<Node> = {}): Node => ({ id: `v${i + 1}`, projectId: "p1", type: "shot_video", planKey: plan.shots[i]!.id, modelId: "fal:mix", seed: 10 + i, status: "idle", params: { motionPrompt: plan.shots[i]!.action, durationSec: plan.shots[i]!.durationSec, spec: resolveSpec(plan, plan.shots[i]!) }, ...over }) as unknown as Node;
const size = { width: 1280, height: 720 };

describe("groupJobEstimate (pure over a fake transaction)", () => {
  const nodes = [video(0), video(1), video(2)];
  it("MULTI_SHOT off (default): undefined for every shot (per-shot pricing as before)", async () => {
    for (const n of nodes) expect(await groupJobEstimate(fakeTx(nodes), registry, n, size, { env: {} })).toBeUndefined();
  });
  it("the group's first shot pays ONE call at the group's total seconds (3 + 4 = 7 s on Kling 3), not two", async () => {
    expect(await groupJobEstimate(fakeTx(nodes), registry, nodes[0]!, size, { env: ON })).toEqual({ groupId: "s1+s2", role: "call", usd: klingUsd(KLING, 7) });
    expect(klingUsd(KLING, 7)).toBeLessThan(klingUsd(KLING, 3) + klingUsd(KLING, 4) + 1e-9);
  });
  it("a member whose first shot is in the same batch (or being made) is $0; the shot in another place is not grouped", async () => {
    expect(await groupJobEstimate(fakeTx(nodes), registry, nodes[1]!, size, { env: ON, batch: new Set(["v1", "v2"]) })).toEqual({ groupId: "s1+s2", role: "member", usd: 0 });
    const busy = [video(0, { status: "running" }), video(1), video(2)];
    expect((await groupJobEstimate(fakeTx(busy), registry, busy[1]!, size, { env: ON }))?.role).toBe("member");
    expect(await groupJobEstimate(fakeTx(nodes), registry, nodes[2]!, size, { env: ON })).toBeUndefined();
  });
  it("a member retaken on its own regenerates the whole group: priced as the group call; first shot not queued + no retake: per shot", async () => {
    expect(await groupJobEstimate(fakeTx(nodes, ["v2"]), registry, nodes[1]!, size, { env: ON })).toMatchObject({ role: "call", usd: klingUsd(KLING, 7) });
    expect(await groupJobEstimate(fakeTx(nodes), registry, nodes[1]!, size, { env: ON })).toBeUndefined();
  });
});

describe("JobsService: the job estimate at creation (DB, MULTI_SHOT=1)", () => {
  const prisma = createPrisma();
  const jobs = new JobsService({ db: prisma } as PrismaService, registry);
  const graph = new GraphService({ db: prisma } as PrismaService);
  const projects: string[] = [];
  beforeAll(async () => {
    process.env.MULTI_SHOT = "1";
    await prisma.user.upsert({ where: { id: DEV_USER_ID }, update: {}, create: { id: DEV_USER_ID, name: "Dev User" } });
    await prisma.creditEntry.create({ data: { userId: DEV_USER_ID, type: "grant", amount: 10_000, idempotencyKey: `test-grant-msest-${randomUUID()}` } });
  });
  afterAll(async () => {
    delete process.env.MULTI_SHOT;
    await prisma.project.deleteMany({ where: { id: { in: projects } } });
    await prisma.$disconnect();
  });

  it("Regenerate all: the group's first shot is estimated as the one group call, its member $0, the other shot per shot", async () => {
    const projectId = (await graph.createProject(DEV_USER_ID, "multi-shot estimate")).id;
    projects.push(projectId);
    await prisma.quickstartSession.create({ data: { projectId, messages: [], plan: plan as never, status: "generating" } });
    const vids: string[] = [];
    for (let i = 0; i < 3; i++) {
      const kf = (await graph.addNode(DEV_USER_ID, projectId, { type: "shot_keyframe", params: { action: plan.shots[i]!.firstFrame, camera: "medium" } })).id;
      const v = video(i);
      const vid = await prisma.node.create({ data: { projectId, type: "shot_video", params: v.params as never, provider: "fal", modelId: "fal:mix", seed: v.seed, status: "idle", planKey: v.planKey } });
      await graph.addEdge(DEV_USER_ID, { fromNodeId: kf, toNodeId: vid.id });
      vids.push(vid.id);
    }
    const { hashes } = await projectHashes(prisma, projectId);
    await prisma.node.updateMany({ where: { projectId, type: "shot_keyframe" }, data: { status: "succeeded", approved: true, outputKey: "fake/kf.png" } });
    for (const n of await prisma.node.findMany({ where: { projectId, type: "shot_keyframe" } })) await prisma.node.update({ where: { id: n.id }, data: { outputHash: hashes.get(n.id)! } });
    const res = await jobs.generateProject(DEV_USER_ID, projectId, randomUUID(), "all");
    const made = await prisma.job.findMany({ where: { id: { in: res.jobIds } } });
    const usdOf = (nodeId: string) => Number(made.find((j) => j.nodeId === nodeId)!.estimateUsd);
    expect(usdOf(vids[0]!)).toBeCloseTo(klingUsd(KLING, 7), 4);
    expect(usdOf(vids[1]!)).toBe(0);
    expect(usdOf(vids[2]!)).toBeCloseTo(klingUsd(KLING, 4), 4);
  });
});
