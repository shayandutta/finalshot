import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createPrisma, DEV_USER_ID, loadEnv } from "@frameloop/db";
import type { PrismaService } from "../prisma.service";
import { GraphService } from "./graph.service";
import { projectHashes } from "./stale";

/**
 * Integration test against the real docker Postgres (SPEC §12, Milestone 2).
 * Builds this graph, pretends everything was generated, then edits charA:
 *
 *   charA ──> kf1 ──> vid1 ──┐
 *   charB ──> kf2 ──> vid2 ──┴──> film
 *   loc ────> kf1, kf2
 */
loadEnv();
const prisma = createPrisma();
const graph = new GraphService({ db: prisma } as PrismaService);
const user = DEV_USER_ID;
let projectId = "";
const ids: Record<string, string> = {};

async function node(name: string, type: Parameters<GraphService["addNode"]>[2]["type"], params: Record<string, unknown>) {
  ids[name] = (await graph.addNode(user, projectId, { type, params })).id;
}
const edge = (from: string, to: string) => graph.addEdge(user, { fromNodeId: ids[from]!, toNodeId: ids[to]! });

/** Simulate a finished generation: every node's output matches its current hash. */
async function markAllGenerated() {
  const { hashes } = await projectHashes(prisma, projectId);
  for (const [id, hash] of hashes) {
    await prisma.node.update({ where: { id }, data: { status: "succeeded", outputHash: hash, outputKey: `fake/${id}` } });
  }
}

beforeAll(async () => {
  await prisma.user.upsert({ where: { id: user }, update: {}, create: { id: user, name: "Dev User" } });
  projectId = (await graph.createProject(user, "M2 integration test")).id;

  await node("charA", "character_sheet", { description: "woman in a red jacket" });
  await node("charB", "character_sheet", { description: "old man with a cane" });
  await node("loc", "location_ref", { description: "rainy rooftop at night" });
  await node("kf1", "shot_keyframe", { action: "she looks over the edge", camera: "wide" });
  await node("kf2", "shot_keyframe", { action: "he lights a cigarette", camera: "close" });
  await node("vid1", "shot_video", { motionPrompt: "slow push in", durationSec: 5 });
  await node("vid2", "shot_video", { motionPrompt: "static", durationSec: 4 });
  await node("film", "final_film", {});

  await edge("charA", "kf1");
  await edge("charB", "kf2");
  await edge("loc", "kf1");
  await edge("loc", "kf2");
  await edge("kf1", "vid1");
  await edge("kf2", "vid2");
  await edge("vid1", "film");
  await edge("vid2", "film");
  await markAllGenerated();
});

afterAll(async () => {
  if (projectId) await prisma.project.delete({ where: { id: projectId } });
  await prisma.$disconnect();
});

describe("stale marking", () => {
  it("editing charA marks only charA, its shot, its video and the film as stale", async () => {
    const res = await graph.updateNode(user, ids.charA!, { params: { description: "woman in a BLUE jacket" } });

    const expected = ["charA", "kf1", "vid1", "film"].map((n) => ids[n]).sort();
    expect([...res.newlyStale].sort()).toEqual(expected);
    expect([...res.staleNodeIds].sort()).toEqual(expected);
    // cost preview: charA 10 + kf1 5 + vid1 (4/s * 5s) 20 + film 1
    expect(res.estimatedCredits).toBe(36);
    expect(res.node.version).toBe(2);

    const project = await graph.getProject(user, projectId);
    const status = (n: string) => project.nodes.find((x) => x.id === ids[n])!.status;
    for (const n of ["charB", "loc", "kf2", "vid2"]) expect(status(n)).toBe("succeeded");
  });

  it("undoing the edit reuses the existing outputs (same hash, never pay twice)", async () => {
    const res = await graph.updateNode(user, ids.charA!, { params: { description: "woman in a red jacket" } });
    expect(res.staleNodeIds).toEqual([]);
    expect(res.estimatedCredits).toBe(0);
  });

  it("rejects invalid params with 400", async () => {
    await expect(graph.updateNode(user, ids.kf1!, { params: { camera: "drone" } })).rejects.toMatchObject({ status: 400 });
  });
});

describe("edge validation", () => {
  it("rejects an edge type not in the table", async () => {
    await expect(edge("vid1", "charA")).rejects.toThrow(/only accepts inputs from character_sheet/) // side/back portraits come from the front one;
    await expect(edge("charA", "vid1")).rejects.toThrow(/only accepts inputs from shot_keyframe/);
  });

  it("rejects a second location or a second keyframe", async () => {
    await node("loc2", "location_ref", { description: "alley" });
    await expect(edge("loc2", "kf1")).rejects.toThrow(/at most 1 location_ref/);
    await expect(edge("kf2", "vid1")).rejects.toThrow(/at most 1 shot_keyframe/);
  });

  it("rejects a duplicate edge", async () => {
    await expect(edge("charA", "kf1")).rejects.toThrow(/already exists/);
  });

  it("rejects edges across projects", async () => {
    const other = await graph.createProject(user, "other");
    try {
      const foreign = await graph.addNode(user, other.id, { type: "shot_keyframe", params: { action: "x", camera: "wide" } });
      await expect(graph.addEdge(user, { fromNodeId: ids.charA!, toNodeId: foreign.id })).rejects.toThrow(/different projects/);
    } finally {
      await prisma.project.delete({ where: { id: other.id } });
    }
  });

  it("adding a new parent to a generated keyframe makes it and its downstream stale", async () => {
    const res = await edge("charB", "kf1");
    expect([...res.newlyStale].sort()).toEqual(["kf1", "vid1", "film"].map((n) => ids[n]).sort());
  });
});
