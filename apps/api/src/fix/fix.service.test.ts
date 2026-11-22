import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { availableCredits, createPrisma, DEV_USER_ID, enqueueContinuityJob, loadEnv, projectHashes } from "@frameloop/db";
import { FixtureTransport, LlmClient } from "@frameloop/llm";
import { ProviderRegistry } from "@frameloop/providers";
import type { LlmService } from "../llm/llm.service";
import type { PrismaService } from "../prisma.service";
import { GraphService } from "../graph/graph.service";
import { JobsService } from "../jobs/jobs.service";
import { FixService } from "./fix.service";

/**
 * Milestone 7 acceptance: red shots regenerate, green shots are untouched,
 * the 2-round limit works. Three shots share one character + location:
 *   SH1 "[fixture:red]"       red   -> planner fixes it
 *   SH2 plain                 green -> must stay untouched
 *   SH3 "[fixture:stubborn]"  red   -> planner can't fix it; stops after 2 rounds
 */
loadEnv();
const RUN = Date.now(); // a fresh credit grant per run (a once-only grant ran dry over many runs)
const prisma = createPrisma();
const db = { db: prisma } as PrismaService;
const llm = { client: new LlmClient(new FixtureTransport(join(process.cwd(), "../../fixtures/llm"))) } as LlmService;
const jobs = new JobsService(db, new ProviderRegistry("mock"));
const fix = new FixService(db, llm, jobs);
const graph = new GraphService(db);
const user = DEV_USER_ID;
let projectId = "";
const ids: Record<string, string> = {};

const add = async (name: string, type: Parameters<GraphService["addNode"]>[2]["type"], params: Record<string, unknown>) => {
  ids[name] = (await graph.addNode(user, projectId, { type, params })).id;
};
const link = (a: string, b: string) => graph.addEdge(user, { fromNodeId: ids[a]!, toNodeId: ids[b]! });

/** Pretend everything is generated (outputs match current hashes), then store verdicts. */
async function generatedWithVerdicts(scores: Record<string, "green" | "red">) {
  const { hashes } = await projectHashes(prisma, projectId);
  for (const [id, hash] of hashes) {
    await prisma.node.update({ where: { id }, data: { status: "succeeded", outputHash: hash, outputKey: `fake/${id}` } });
  }
  for (const [video, score] of Object.entries(scores)) {
    const nodeId = ids[video]!;
    const jobId = await prisma.$transaction((tx) =>
      enqueueContinuityJob(tx, { projectId, nodeId, inputHash: hashes.get(nodeId)!, provider: "fixture", idempotencyKey: randomUUID() }),
    );
    await prisma.outbox.deleteMany({ where: { jobId } }); // no worker in this test
    await prisma.continuityResult.create({
      data: { nodeId, jobId, cacheKey: randomUUID(), score, sameFace: score === "red" ? 4 : 9, outfitMatches: score !== "red", settingConsistent: true, reason: `${score} verdict`, framesKeys: [] },
    });
  }
}

beforeAll(async () => {
  await prisma.user.upsert({ where: { id: user }, update: {}, create: { id: user, name: "Dev User" } });
  await prisma.creditEntry.upsert({ where: { idempotencyKey: `test-grant-fix-${RUN}` }, update: {}, create: { userId: user, type: "grant", amount: 10_000, idempotencyKey: `test-grant-fix-${RUN}` } }); // fresh per run
  projectId = (await graph.createProject(user, "fix test")).id;
  await add("char", "character_sheet", { description: "woman, yellow raincoat" });
  await add("loc", "location_ref", { description: "cliff" });
  for (const [n, action] of [["1", "she turns [fixture:red]"], ["2", "she waves"], ["3", "he turns [fixture:stubborn]"]] as const) {
    await add(`kf${n}`, "shot_keyframe", { action, camera: "medium" });
    await add(`vid${n}`, "shot_video", { motionPrompt: "push in", durationSec: 4 });
    await link("char", `kf${n}`);
    await link("loc", `kf${n}`);
    await link(`kf${n}`, `vid${n}`);
  }
  await generatedWithVerdicts({ vid1: "red", vid2: "green", vid3: "red" });
});

afterAll(async () => {
  await prisma.project.delete({ where: { id: projectId } });
  await prisma.$disconnect();
});

const node = (n: string) => prisma.node.findUniqueOrThrow({ where: { id: ids[n] } });

describe("fix drifted shots", () => {
  it("previews only the red shots, with new prompts and a cost", async () => {
    const preview = await fix.preview(user, projectId);
    expect(preview.shots.map((s) => s.videoNodeId).sort()).toEqual([ids.vid1, ids.vid3].sort());
    const sh1 = preview.shots.find((s) => s.videoNodeId === ids.vid1)!;
    expect(sh1.oldPrompt).toContain("[fixture:red]");
    expect(sh1.newPrompt).not.toContain("[fixture:red]");
    expect(sh1.round).toBe(1);
    expect(preview.estimatedCredits).toBe(2 * (5 + 4 * 4)); // keyframe 5 + video 4/s * 4s, per shot
    expect(preview.needsManual).toEqual([]);
  });

  it("confirm regenerates only the red shots; green shots are untouched", async () => {
    const before = await availableCredits(prisma, user);
    const preview = await fix.preview(user, projectId);
    const res = await fix.confirm(user, projectId, randomUUID(), preview.shots.map((s) => ({ keyframeNodeId: s.keyframeNodeId, newPrompt: s.newPrompt })));

    const jobs = await prisma.job.findMany({ where: { id: { in: res.jobIds } } });
    // Part D storyboard: the redrawn keyframes wait for the user's approval; their videos are not queued yet
    expect(jobs.map((j) => j.nodeId).sort()).toEqual([ids.kf1, ids.kf3].sort());
    expect(res.skipped.map((x) => x.nodeId).sort()).toEqual([ids.vid1, ids.vid3].sort());
    expect(await availableCredits(prisma, user)).toBe(before - jobs.reduce((t, j) => t + j.costEstimate, 0));

    expect((await node("kf1")).fixRounds).toBe(1);
    expect(((await node("kf1")).params as any).action).toBe(preview.shots.find((s) => s.keyframeNodeId === ids.kf1)!.newPrompt);
    for (const n of ["kf2", "vid2", "char", "loc"]) expect((await node(n)).status).toBe("succeeded");
    expect((await node("kf2")).version).toBe(1);
  });

  it("stops after 2 rounds: the shot stays red and is flagged for a manual edit", async () => {
    // round 1 is done; regenerate SH3 (still red, it is stubborn) and fix it a second time
    await generatedWithVerdicts({ vid1: "green", vid2: "green", vid3: "red" });
    const round2 = await fix.preview(user, projectId);
    expect(round2.shots.map((s) => [s.videoNodeId, s.round])).toEqual([[ids.vid3, 2]]);
    await fix.confirm(user, projectId, randomUUID(), [{ keyframeNodeId: ids.kf3!, newPrompt: round2.shots[0]!.newPrompt }]);

    await generatedWithVerdicts({ vid3: "red" });
    const round3 = await fix.preview(user, projectId);
    expect(round3.shots).toEqual([]);
    expect(round3.needsManual.map((s) => s.videoNodeId)).toEqual([ids.vid3]);
    await expect(fix.confirm(user, projectId, randomUUID(), [{ keyframeNodeId: ids.kf3!, newPrompt: "x".repeat(20) }])).rejects.toMatchObject({ status: 422 });
  });

  it("a manual edit resets the rounds", async () => {
    await graph.updateNode(user, ids.kf3!, { params: { action: "he turns, hand edited" } });
    expect((await node("kf3")).fixRounds).toBe(0);
  });
});
