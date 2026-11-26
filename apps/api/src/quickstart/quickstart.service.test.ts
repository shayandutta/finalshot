import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createPrisma, DEV_USER_ID, loadEnv } from "@frameloop/db";
import type { PrismaService } from "../prisma.service";
import type { LlmService } from "../llm/llm.service";
import { FixtureTransport, LlmClient } from "@frameloop/llm";
import { join } from "node:path";
import { GraphService } from "../graph/graph.service";
import { QuickstartService } from "./quickstart.service";

/** Milestone 5 acceptance: fixture LLM (zero API calls) -> shot list -> graph. */
loadEnv();
const prisma = createPrisma();
const llm = { client: new LlmClient(new FixtureTransport(join(process.cwd(), "../../fixtures/llm"))) } as LlmService;
const quickstart = new QuickstartService({ db: prisma } as PrismaService, llm);
const graph = new GraphService({ db: prisma } as PrismaService);
const user = DEV_USER_ID;
const projects: string[] = [];

async function newProject() {
  const p = await graph.createProject(user, "quickstart test");
  projects.push(p.id);
  return p.id;
}

beforeAll(async () => {
  await prisma.user.upsert({ where: { id: user }, update: {}, create: { id: user, name: "Dev User" } });
});
afterAll(async () => {
  await prisma.project.deleteMany({ where: { id: { in: projects } } });
  await prisma.$disconnect();
});

describe("quickstart", () => {
  it("a sample script produces a valid shot list", async () => {
    const { shotList, repairs } = await quickstart.breakDown(user, await newProject(), "A keeper and a stranger relight an old lighthouse.");
    expect(repairs).toBe(0);
    expect(shotList.shots).toHaveLength(4);
  });

  it("a forced invalid response triggers the repair loop", async () => {
    const { repairs } = await quickstart.breakDown(user, await newProject(), "script [fixture:invalid-first]");
    expect(repairs).toBe(1);
  });

  it("output that stays invalid after 2 repairs is a 422", async () => {
    await expect(quickstart.breakDown(user, await newProject(), "x [fixture:always-invalid]")).rejects.toMatchObject({ status: 422 });
  });

  it("the approved list builds the right graph", async () => {
    const id = await newProject();
    const { shotList } = await quickstart.breakDown(user, id, "A keeper and a stranger relight an old lighthouse.");
    await quickstart.approve(user, id, shotList);

    const p = await graph.getProject(user, id);
    const count = (t: string) => p.nodes.filter((n) => n.type === t).length;
    expect([count("character_sheet"), count("location_ref"), count("shot_keyframe"), count("shot_video"), count("final_film")]).toEqual([2, 2, 4, 4, 1]);
    expect(p.title).toBe("The Last Lighthouse");

    // shot 3 has both characters + the lamp room: 3 inputs on its keyframe
    const kf3 = p.nodes.find((n) => n.type === "shot_keyframe" && String((n.params as any).action).startsWith("They stand"))!;
    expect(p.edges.filter((e) => e.toNodeId === kf3.id)).toHaveLength(3);

    // film: 4 video inputs, shotOrder in shot order
    const film = p.nodes.find((n) => n.type === "final_film")!;
    expect(p.edges.filter((e) => e.toNodeId === film.id)).toHaveLength(4);
    const order = (film.params as { shotOrder: string[] }).shotOrder;
    const durations = order.map((vid) => (p.nodes.find((n) => n.id === vid)!.params as any).durationSec);
    expect(durations).toEqual([5, 4, 5, 6]);
    expect(p.nodes.every((n) => n.status === "idle")).toBe(true); // nothing generated
  });

  it("GAPS #1: refMedia only on a Seedance reference-to-video node of a shot that has one; other params unchanged", async () => {
    const id = await newProject();
    const { shotList } = await quickstart.breakDown(user, id, "A keeper and a stranger relight an old lighthouse.");
    const [s1, s2] = [...shotList.shots].sort((a, b) => a.order - b.order);
    const refVideo = { assetId: "vid-1", role: "motion" as const, segments: [{ shotId: s1!.id, inSec: 1, outSec: 4 }] };
    const withRef = { ...shotList, refVideo, shots: shotList.shots.map((s) => (s.id === s2!.id ? { ...s, spec: { ...s.spec, speech: { assetId: "aud-1", inSec: 0, outSec: 2 } } } : s)) } as typeof shotList;
    await quickstart.approve(user, id, shotList);
    const videos = async () => Object.fromEntries((await prisma.node.findMany({ where: { projectId: id, type: "shot_video" } })).map((n) => [n.planKey, n.params as Record<string, unknown>]));
    const before = await videos();
    // a model without reference inputs (here mock): the plan's reference video changes nothing (same params = same hash)
    await prisma.$transaction((tx) => quickstart.syncIn(tx, id, { ...shotList, refVideo }));
    expect(await videos()).toEqual(before);
    // on Seedance reference-to-video: shot 1 gets the video segment, shot 2 (speaking) its recording slice, the rest nothing
    await prisma.node.updateMany({ where: { projectId: id, type: "shot_video" }, data: { modelId: "fal:bytedance/seedance-2.0/reference-to-video", provider: "fal" } });
    await prisma.$transaction((tx) => quickstart.syncIn(tx, id, withRef));
    const after = await videos();
    expect(after[s1!.id]!.refMedia).toEqual({ videos: [{ assetId: "vid-1", role: "motion", inSec: 1, outSec: 4 }] });
    expect(after[s2!.id]!.refMedia).toEqual({ audios: [{ assetId: "aud-1", inSec: 0, outSec: 2 }] });
    expect(after[s2!.id]!.speech).toMatchObject({ assetId: "aud-1", inSec: 0, outSec: 2 });
    for (const s of shotList.shots.filter((x) => x.id !== s1!.id && x.id !== s2!.id)) expect(after[s.id]).toEqual(before[s.id]);
  });

  it("refuses an edited list with a broken reference, and a non-empty canvas", async () => {
    const id = await newProject();
    const { shotList } = await quickstart.breakDown(user, id, "A keeper and a stranger relight an old lighthouse.");
    const broken = structuredClone(shotList);
    broken.shots[0]!.characterIds = ["nobody"];
    await expect(quickstart.approve(user, id, broken)).rejects.toMatchObject({ status: 422 });

    await quickstart.approve(user, id, shotList);
    const nodes = await prisma.node.count({ where: { projectId: id } });
    // retry after a failed start (e.g. too few credits): nothing generated yet -> rebuilt, not refused
    await quickstart.approve(user, id, shotList);
    expect(await prisma.node.count({ where: { projectId: id } })).toBe(nodes);

    // once anything has been generated, the canvas is no longer empty: refuse
    const node = await prisma.node.findFirstOrThrow({ where: { projectId: id } });
    await prisma.job.create({ data: { projectId: id, nodeId: node.id, kind: "generation", provider: "mock", costEstimate: 1, inputHash: "h", idempotencyKey: `t-${id}` } });
    await expect(quickstart.approve(user, id, shotList)).rejects.toMatchObject({ status: 409 });
  });
});
