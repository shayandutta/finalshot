import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { createPrisma, DEV_USER_ID, loadEnv, projectHashes } from "@frameloop/db";
import { FixtureTransport, LlmClient } from "@frameloop/llm";
import { ProviderRegistry } from "@frameloop/providers";
import { filmFileName } from "@frameloop/shared";
import type { PrismaService } from "../prisma.service";
import type { LlmService } from "../llm/llm.service";
import { JobsService } from "../jobs/jobs.service";
import { StorageService } from "../storage.service";
import { QuickstartChatService } from "./chat.service";
import { QuickstartService } from "./quickstart.service";
import { planUsd } from "./estimate";

/** Q2: plan estimate, generating -> done, Remake (new video takes only), Download named after the film. */
loadEnv();
const prisma = createPrisma();
const db = { db: prisma } as PrismaService;
const llm = { client: new LlmClient(new FixtureTransport(join(process.cwd(), "../../fixtures/llm"))) } as LlmService;
const storage = new StorageService();
const chat = new QuickstartChatService(db, llm, new QuickstartService(db, llm), new JobsService(db, new ProviderRegistry("mock")), storage);
const user = DEV_USER_ID;
const GRANT_KEY = `test-grant-chat-${Date.now()}`;
const projects: string[] = [];

/** Wait until a session is no longer planning. */
async function settle(id: string) {
  for (let i = 0; i < 200; i++) {
    const now = await chat.get(user, id);
    if (now.status !== "planning") return now;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error("planning did not finish");
}

async function planned() {
  const s = await chat.create(user, { text: "A keeper and a stranger relight an old lighthouse.", aspect: "16:9", durationSec: 20, attachmentIds: [], concepts: false });
  projects.push(s.projectId);
  for (let i = 0; i < 100; i++) {
    const now = await chat.get(user, s.id);
    if (now.status !== "planning") return now;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error("planning did not finish");
}

/** Pretend the worker finished everything: outputs match the current hashes, jobs succeeded, a film file exists. */
async function finishAll(projectId: string) {
  await prisma.$transaction(async (tx) => {
    const { nodes, hashes } = await projectHashes(tx, projectId);
    // Part D: the user approved every keyframe of the storyboard and animated it
    for (const n of nodes) await tx.node.update({ where: { id: n.id }, data: { status: "succeeded", outputHash: hashes.get(n.id)!, outputKey: `projects/${projectId}/nodes/${n.id}/out.${n.type === "shot_video" || n.type === "final_film" ? "mp4" : "png"}`, ...(n.type === "shot_keyframe" ? { approved: true } : {}) } });
    await tx.job.updateMany({ where: { projectId, status: { in: ["queued", "running"] } }, data: { status: "succeeded", finishedAt: new Date() } });
  });
  const film = await prisma.node.findFirstOrThrow({ where: { projectId, type: "final_film" } });
  await storage.storage.put(film.outputKey!, Buffer.from("mp4"), "video/mp4");
}

beforeAll(async () => {
  await prisma.user.upsert({ where: { id: user }, update: {}, create: { id: user, name: "Dev User" } });
  await prisma.creditEntry.upsert({ where: { idempotencyKey: GRANT_KEY }, update: {}, create: { userId: user, type: "grant", amount: 10_000, idempotencyKey: GRANT_KEY } }); // a fresh grant per run: a once-only grant ran dry over many runs
});
afterAll(async () => {
  await prisma.project.deleteMany({ where: { id: { in: projects } } });
  await prisma.$disconnect();
});

describe("Quickstart session (Q2)", () => {
  it("a ready plan carries a price and time estimate (free tier: $0, default minutes without history)", async () => {
    const s = await planned();
    expect(s.status).toBe("ready");
    expect(s.estimate).toMatchObject({ usd: 0, free: true });
    expect(s.estimate!.minutes).toBeGreaterThanOrEqual(1);
    // price before spend: Approve's own price (references + keyframes, dry run), and the dry run saved no graph or job
    expect(s.estimate!.approveUsd).toBe(0);
    expect(await prisma.node.count({ where: { projectId: s.projectId } })).toBe(0);
    expect(await prisma.job.count({ where: { projectId: s.projectId } })).toBe(0);
  });

  it("Remake makes new video takes from the same plan and images, then Download is named after the film", async () => {
    const s = await planned();
    await chat.approve(user, s.id);

    await finishAll(s.projectId);
    expect((await chat.get(user, s.id)).status).toBe("done"); // generating -> done once nothing is in flight

    const before = await prisma.node.findMany({ where: { projectId: s.projectId }, orderBy: { id: "asc" } });
    const jobsBefore = await prisma.job.count({ where: { projectId: s.projectId } });
    const r = await chat.remake(user, s.id);
    expect(r.status).toBe("generating");

    const newJobs = await prisma.job.findMany({ where: { projectId: s.projectId }, orderBy: { createdAt: "asc" }, skip: jobsBefore, include: { node: true } });
    const videos = before.filter((n) => n.type === "shot_video").length;
    expect(newJobs.map((j) => j.node.type).sort()).toEqual([...Array(videos).fill("shot_video"), "final_film"].sort()); // no image jobs: nothing re-planned or redrawn
    const after = await prisma.node.findMany({ where: { projectId: s.projectId }, orderBy: { id: "asc" } });
    for (const [i, n] of after.entries()) {
      if (n.type === "shot_video") expect(n.seed).not.toBe(before[i]!.seed); // new takes
      else if (n.type !== "final_film") expect([n.seed, n.status, n.outputHash]).toEqual([before[i]!.seed, "succeeded", before[i]!.outputHash]); // images reused
    }

    const { url, filename } = await chat.download(user, s.projectId);
    const title = (await prisma.project.findUniqueOrThrow({ where: { id: s.projectId } })).title;
    expect(filename).toBe(filmFileName(title));
    expect(decodeURIComponent(url)).toContain(`attachment; filename="${filename}"`);
  });

  it("Download serves the file the player shows: the film node's (finished) file, never the raw film or a clip (PHASE 2a)", async () => {
    const s = await planned();
    await chat.approve(user, s.id);
    await finishAll(s.projectId);
    // the worker with FINISH_ENABLED=1: the node holds the finished film, the raw one sits next to it
    const film = await prisma.node.findFirstOrThrow({ where: { projectId: s.projectId, type: "final_film" } });
    const finished = `projects/${s.projectId}/nodes/${film.id}/finished.mp4`, raw = `projects/${s.projectId}/nodes/${film.id}/finished.raw.mp4`;
    await prisma.node.update({ where: { id: film.id }, data: { outputKey: finished } });
    await prisma.job.create({ data: { projectId: s.projectId, nodeId: film.id, kind: "assembly", provider: "ffmpeg", costEstimate: 0, inputHash: "take", idempotencyKey: `test-${randomUUID()}`, status: "succeeded", outputKey: finished,
      request: { finish: { applied: true, provider: "modal-finish", size: [1920, 1080], rawKey: raw } } } });

    const { url } = await chat.download(user, s.projectId);
    const path = new URL(url).pathname;
    // the player plays the node's outputUrl, presigned from node.outputKey (projects.controller): same key
    expect(path.endsWith(`/${finished}`)).toBe(true);
    expect(path).not.toContain("raw");
    const clips = await prisma.node.findMany({ where: { projectId: s.projectId, type: "shot_video" } });
    for (const c of clips) expect(path.endsWith(`/${c.outputKey}`)).toBe(false);
  });

  it("a follow-up plan on a generated film regenerates only what changed (real estimate first)", async () => {
    const s = await planned();
    await chat.approve(user, s.id);
    await finishAll(s.projectId);
    expect((await chat.get(user, s.id)).status).toBe("done");

    // follow-up: shot 2 gets a new action, everything else stays
    const plan = structuredClone(s.plan!) as NonNullable<typeof s.plan> & { shots: { action: string; order: number }[] };
    const second = plan.shots.find((x) => x.order === 2)!;
    second.action = "At night, the stranger lights a match and the lamp flickers on.";
    await prisma.quickstartSession.update({ where: { id: s.id }, data: { plan: plan as never, status: "ready" } });

    const ready = await chat.get(user, s.id);
    expect(ready.estimate).toMatchObject({ regenerate: 2, free: true }); // shot 2's keyframe + video
    expect(ready.estimate!.reused).toBeGreaterThan(2);
    expect(ready.estimate!.approveUsd).toBe(0); // Approve starts only shot 2's keyframe (mock: $0)
    expect(await prisma.node.count({ where: { projectId: s.projectId, status: "stale" } })).toBe(0); // the preview saved nothing

    const jobsBefore = await prisma.job.count({ where: { projectId: s.projectId } });
    await chat.approve(user, s.id); // not refused any more
    const newJobs = await prisma.job.findMany({ where: { projectId: s.projectId }, orderBy: { createdAt: "asc" }, skip: jobsBefore, include: { node: true } });
    expect(newJobs.map((j) => j.node.type).sort()).toEqual(["shot_keyframe"]); // Part D: its video waits for the new keyframe's approval
    expect((newJobs.find((j) => j.node.type === "shot_keyframe")!.node.params as { action: string }).action).toBe(second.action);
  });

  it("a full-story idea skips the story step but its shot list still follows the A2.5 rules", async () => {
    const story = Array.from({ length: 90 }, (_, i) => (i % 9 === 0 ? "Mara climbs to the lighthouse in the storm." : "word")).join(" ");
    const s = await chat.create(user, { text: story, aspect: "16:9", durationSec: 20, attachmentIds: [], concepts: false });
    projects.push(s.projectId);
    let now = s;
    for (let i = 0; i < 100 && now.status === "planning"; i++) { await new Promise((r) => setTimeout(r, 50)); now = await chat.get(user, s.id); }
    expect(now.status).toBe("ready");
    const plan = now.plan as { story?: unknown; script?: string[]; beats: unknown[] };
    expect(plan.story).toBeUndefined(); // no develop_story call
    expect(plan.script?.length).toBeGreaterThan(0); // still scripted
    expect(plan.beats.length).toBeGreaterThanOrEqual(3); // beats / continuity / coverage checked (checkStory)
    const steps = now.messages.flatMap((m) => m.steps ?? []);
    expect(steps.find((x) => x.id === "story")?.note).toMatch(/full story: no story step/);
  });

  it("inserting a new shot 1 regenerates only that shot and the film (shots match by id, not position)", async () => {
    const s = await planned();
    await chat.approve(user, s.id);
    await finishAll(s.projectId);
    expect((await chat.get(user, s.id)).status).toBe("done");

    type Plan = NonNullable<typeof s.plan> & { shots: { id: string; order: number; action: string; characterIds: string[]; locationId: string | null; camera: string; durationSec: number }[] };
    const plan = structuredClone(s.plan!) as Plan;
    const first = plan.shots.find((x) => x.order === 1)!;
    plan.shots = [
      // its own first frame: two shots may not describe the same frame (R3)
      { ...first, id: "s-new", order: 1, action: "A gull lands on the railing outside the lighthouse at dusk.", firstFrame: "Medium shot from below of a white gull perched on a rusted iron railing, dusk sky behind it.", durationSec: 3, camera: "medium", angle: "low" } as Plan["shots"][number],
      ...plan.shots.map((x) => ({ ...x, order: x.order + 1 })), // every old shot moves down one place, same id
    ];
    await prisma.quickstartSession.update({ where: { id: s.id }, data: { plan: plan as never, status: "ready" } });
    expect((await chat.get(user, s.id)).estimate).toMatchObject({ regenerate: 2 }); // the new keyframe + video only

    const jobsBefore = await prisma.job.count({ where: { projectId: s.projectId } });
    await chat.approve(user, s.id);
    const newJobs = await prisma.job.findMany({ where: { projectId: s.projectId }, orderBy: { createdAt: "asc" }, skip: jobsBefore, include: { node: true } });
    expect(newJobs.map((j) => j.node.type).sort()).toEqual(["shot_keyframe"]); // Part D: no video before its keyframe is approved
    expect(newJobs.find((j) => j.node.type === "shot_keyframe")!.node.planKey).toBe("s-new");
    const film = await prisma.node.findFirstOrThrow({ where: { projectId: s.projectId, type: "final_film" } });
    const order = (film.params as { shotOrder: string[] }).shotOrder;
    expect(order[0]).toBe((await prisma.node.findFirstOrThrow({ where: { projectId: s.projectId, type: "shot_video", planKey: "s-new" } })).id); // the new shot plays first
    expect(order).toHaveLength(plan.shots.length);
  });

  it("PHASE 4: the repair loop rejects a 'continues' shot in another place; CONTINUITY_LAST_FRAME=1 adds only that shot's video -> keyframe edge", async () => {
    const s = await chat.create(user, { text: "A keeper and a stranger relight an old lighthouse. [fixture:continuity]", aspect: "16:9", durationSec: 20, attachmentIds: [], concepts: false });
    projects.push(s.projectId);
    let now = s;
    for (let i = 0; i < 100 && now.status === "planning"; i++) { await new Promise((r) => setTimeout(r, 50)); now = await chat.get(user, s.id); }
    expect(now.status).toBe("ready");
    // the first reply had s3 continuing s2 across places (l1 -> l2): one repair, the second reply passes
    expect(now.messages.flatMap((m) => m.steps ?? []).find((x) => x.id === "check")?.note).toMatch(/Fixed 1 issue/);
    const shots = (now.plan as { shots: { id: string; continues?: boolean; direction?: string | null }[] }).shots;
    expect(shots.find((x) => x.id === "s2")).toMatchObject({ continues: true, direction: "ltr" }); // "left to right" normalised
    expect(shots.find((x) => x.id === "s3")!.continues).toBeUndefined();

    const prev = process.env.CONTINUITY_LAST_FRAME;
    process.env.CONTINUITY_LAST_FRAME = "1";
    try {
      await chat.approve(user, s.id);
    } finally {
      if (prev === undefined) delete process.env.CONTINUITY_LAST_FRAME; else process.env.CONTINUITY_LAST_FRAME = prev;
    }
    const nodes = await prisma.node.findMany({ where: { projectId: s.projectId } });
    const of = (type: string, planKey: string) => nodes.find((n) => n.type === type && n.planKey === planKey)!;
    const cont = await prisma.edge.findMany({ where: { projectId: s.projectId, from: { type: "shot_video" }, to: { type: "shot_keyframe" } } });
    expect(cont.map((e) => [e.fromNodeId, e.toNodeId])).toEqual([[of("shot_video", "s1").id, of("shot_keyframe", "s2").id]]);
    // the plan fields never reach node params (hashed): only the edge changes s2's keyframe hash
    for (const n of nodes) expect(JSON.stringify(n.params)).not.toMatch(/"(continues|timePasses|direction)"/);
    // storyboard first (Part D, Shayan 2026-11-22): approve queues references + keyframes only; the keyframe that
    // continues from shot 1's video has no job until shot 1 is animated
    const kfJob = await prisma.job.findFirst({ where: { nodeId: of("shot_keyframe", "s2").id } });
    expect(kfJob).toBeNull();

    // flag off on a follow-up sync: the edge goes, nothing else changes
    const { hashes: before } = await prisma.$transaction((tx) => projectHashes(tx, s.projectId));
    await prisma.$transaction((tx) => new QuickstartService(db, llm).syncIn(tx, s.projectId, now.plan as never));
    expect(await prisma.edge.count({ where: { projectId: s.projectId, from: { type: "shot_video" }, to: { type: "shot_keyframe" } } })).toBe(0);
    const { hashes: after } = await prisma.$transaction((tx) => projectHashes(tx, s.projectId));
    const changed = [...after].filter(([id, h]) => before.get(id) !== h).map(([id]) => nodes.find((n) => n.id === id)!);
    expect(changed.map((n) => `${n.type}:${n.planKey ?? ""}`).sort()).toEqual(["final_film:", "shot_keyframe:s2", "shot_video:s2"]);
  });

  it("Round 2c: a real person named is a question at approve (own photo with permission / an invented character), never a 422", async () => {
    const s = await planned();
    expect(s.plan!.realPeople).toEqual([]); // the planner returns [] for fictional ideas
    await prisma.quickstartSession.update({ where: { id: s.id }, data: { plan: { ...(s.plan as object), realPeople: ["A Famous Actor"] } as never } });
    const asked = await chat.approve(user, s.id);
    expect(asked.status).toBe("needs_answer");
    expect(asked.needsAnswer![0]!.id).toBe("people:real");
    expect(asked.needsAnswer![0]!.options.map((o) => o.label)).toEqual(["Use my own photo of them, with their permission", "Make an invented character instead"]);
    expect(await prisma.job.count({ where: { projectId: s.projectId } })).toBe(0); // nothing started
    // "Make an invented character instead" re-plans with that instruction
    const next = await chat.answer(user, s.id, { questionId: "people:real", option: 1 });
    expect(next.status).toBe("planning");
    expect(next.messages.at(-2)?.text ?? next.messages.find((m) => m.role === "user" && m.text?.startsWith("Replace A Famous Actor"))?.text).toBeTruthy();
    await settle(s.id);
  });

  it("Round 2c: a face photo without consent becomes the consent question inline (one tap, then planning starts)", async () => {
    const asset = await prisma.userAsset.create({ data: { userId: user, storageKey: "x", mimeType: "image/png", sizeBytes: 1, status: "ready", hasFace: true } });
    const asked = await chat.create(user, { text: "a walk on the beach", aspect: "16:9", durationSec: 10, attachmentIds: [asset.id], concepts: false });
    projects.push(asked.projectId);
    expect(asked.status).toBe("needs_answer");
    expect(asked.needsAnswer!.map((q) => q.id)).toEqual([`consent:${asset.id}`]);
    const go = await chat.answer(user, asked.id, { questionId: `consent:${asset.id}`, option: 0 });
    expect(go.status).toBe("planning");
    expect((await prisma.userAsset.findUniqueOrThrow({ where: { id: asset.id } })).consentAt).not.toBeNull();
    await settle(asked.id);
    await prisma.userAsset.delete({ where: { id: asset.id } });
  });

  it("ambient shots are video clips too (no living stills in films; the still is only the GPU fallback)", async () => {
    const s = await planned();
    const plan = structuredClone(s.plan!) as NonNullable<typeof s.plan> & { shots: { order: number; motion?: string; characterIds: string[] }[] };
    // R6: only a shot without people may be ambient (an empty place)
    Object.assign(plan.shots.find((x) => x.order === 1)!, { motion: "ambient", characterIds: [] });
    await prisma.quickstartSession.update({ where: { id: s.id }, data: { plan: plan as never } });
    await chat.approve(user, s.id);
    const videos = await prisma.node.findMany({ where: { projectId: s.projectId, type: "shot_video" }, orderBy: { createdAt: "asc" } });
    expect(videos.every((v) => v.modelId !== "still:ffmpeg")).toBe(true);
    expect((videos[0]!.params as { motion?: string }).motion).toBe("ambient"); // kept as a plan note
    // the same video model as any other clip (no video job before "Animate approved shots": storyboard first)
    expect(videos[0]!.modelId).toBe(videos[1]!.modelId);
  });

  it("the real approve path keeps the camera words, the scene light and the shot size on the nodes (not just in unit prompts)", async () => {
    const s = await planned();
    const plan = structuredClone(s.plan!) as NonNullable<typeof s.plan> & { shots: { order: number; cameraMoveText?: string; locationId: string | null }[]; locations: { id: string; light?: string }[] };
    const shot = plan.shots.find((x) => x.order === 1)!;
    shot.cameraMoveText = "slow orbit around her";
    const loc = plan.locations.find((l) => l.id === shot.locationId)!;
    loc.light = "Faint amber glow on the horizon before sunrise";
    await prisma.quickstartSession.update({ where: { id: s.id }, data: { plan: plan as never } });
    await chat.approve(user, s.id);
    const nodes = await prisma.node.findMany({ where: { projectId: s.projectId, planKey: (shot as { id?: string }).id } });
    const kf = nodes.find((n) => n.type === "shot_keyframe")!.params as Record<string, unknown>;
    const video = nodes.find((n) => n.type === "shot_video")!.params as Record<string, unknown>;
    expect(kf.cameraMoveText).toBe("slow orbit around her");
    expect(video).toMatchObject({ cameraMoveText: "slow orbit around her", light: "Faint amber glow on the horizon before sunrise" });
    expect(typeof video.camera).toBe("string");
  });

  it("Round 2c: planner claude without ANTHROPIC_API_KEY plans on Gemini with a note (never a refusal, never silent)", async () => {
    const s = await chat.create(user, { text: "A hiker climbs a ridge at dawn", aspect: "16:9", durationSec: 15, attachmentIds: [], planner: "claude", concepts: false });
    projects.push(s.projectId);
    expect(s.status).toBe("planning");
    expect(s.messages.some((m) => m.role === "assistant" && /planned on Gemini/.test(m.text ?? ""))).toBe(true);
    expect(s.messages[0]!.planner).toBeUndefined();
    await settle(s.id);
  });

  it("film file names", () => {
    expect(filmFileName("The Ascent")).toBe("The Ascent.mp4");
    expect(filmFileName('A/B: "quotes"?')).toBe("AB quotes.mp4");
    expect(filmFileName("   ")).toBe("film.mp4");
  });

  it("paid estimate: gpt-image-2 references + keyframes + Seedance Fast 480p per shot", () => {
    const plan = { title: "t", characters: [{ id: "c1" }], locations: [{ id: "l1" }], shots: [{ characterIds: ["c1"], locationId: "l1", durationSec: 5 }] } as never;
    expect(planUsd(plan, "16:9", null)).toBe(0);
    const usd = planUsd(plan, "16:9", { draftModel: "bytedance/seedance-2.0/fast/image-to-video" });
    expect(usd).toBeGreaterThan(0.5); // ~$0.24 images + ~$0.53 clip
    expect(usd).toBeLessThan(1.2);
  });
});


/** Part D, Director mode: keyframes first, approve/redo per shot, "Animate approved shots" is the only path to video. */
describe("storyboard gate (Part D)", () => {
  const types = async (projectId: string, skip = 0) => (await prisma.job.findMany({ where: { projectId }, orderBy: { createdAt: "asc" }, skip, include: { node: true } })).map((j) => j.node.type).sort();
  /** the worker made the references + keyframes (no video ran) */
  async function imagesDone(projectId: string) {
    await prisma.$transaction(async (tx) => {
      const { nodes, hashes } = await projectHashes(tx, projectId);
      for (const n of nodes.filter((x) => x.type !== "shot_video" && x.type !== "final_film")) await tx.node.update({ where: { id: n.id }, data: { status: "succeeded", outputHash: hashes.get(n.id)!, outputKey: `projects/${projectId}/nodes/${n.id}/out.png` } });
      await tx.job.updateMany({ where: { projectId, status: { in: ["queued", "running"] } }, data: { status: "succeeded", finishedAt: new Date() } });
    });
  }

  it("Approve makes references and keyframes only; Animate is refused until a keyframe is approved, then queues only approved shots", async () => {
    const s = await planned();
    await chat.approve(user, s.id);
    const first = await types(s.projectId);
    expect(first).not.toContain("shot_video");
    expect(first).not.toContain("final_film");
    expect(first).toContain("shot_keyframe");
    await imagesDone(s.projectId);
    await expect(chat.animate(user, s.id, `animate-${randomUUID()}`)).rejects.toMatchObject({ status: 422 });

    const keyframes = await prisma.node.findMany({ where: { projectId: s.projectId, type: "shot_keyframe" }, orderBy: { createdAt: "asc" } });
    const jobs = new JobsService(db, new ProviderRegistry("mock"));
    await jobs.setApproval(user, keyframes[0]!.id, true);
    const before = await prisma.job.count({ where: { projectId: s.projectId } });
    const r = await chat.animate(user, s.id, `animate-${randomUUID()}`);
    expect(r.animated).toBe(1);
    expect(r.filmQueued).toBe(false); // the other shots are not approved yet
    expect(await types(s.projectId, before)).toEqual(["shot_video"]);
    const video = await prisma.job.findFirstOrThrow({ where: { projectId: s.projectId, node: { type: "shot_video" } }, include: { node: true } });
    expect(video.node.planKey).toBe(keyframes[0]!.planKey);
    // a video can never be generated on its own while its keyframe is unapproved
    const other = await prisma.node.findFirstOrThrow({ where: { projectId: s.projectId, type: "shot_video", planKey: keyframes[1]!.planKey } });
    await expect(jobs.generateNode(user, other.id, `gen-${randomUUID()}`)).rejects.toMatchObject({ status: 422 });
  });

  it("Approve all approves every keyframe with a current image in one call and starts no job; others are skipped", async () => {
    const s = await planned();
    await chat.approve(user, s.id);
    await imagesDone(s.projectId);
    const keyframes = await prisma.node.findMany({ where: { projectId: s.projectId, type: "shot_keyframe" }, orderBy: { createdAt: "asc" } });
    expect(keyframes.length).toBeGreaterThan(1);
    const jobs = new JobsService(db, new ProviderRegistry("mock"));
    await jobs.setApproval(user, keyframes[0]!.id, true); // already approved: not counted again
    await prisma.node.update({ where: { id: keyframes[1]!.id }, data: { status: "running" } }); // still being made: skipped
    const before = await prisma.job.count({ where: { projectId: s.projectId } });
    const r = await jobs.approveAllKeyframes(user, s.projectId);
    expect(r.skipped).toEqual([keyframes[1]!.id]);
    expect(r.approved.sort()).toEqual(keyframes.slice(2).map((k) => k.id).sort());
    const after = await prisma.node.findMany({ where: { projectId: s.projectId, type: "shot_keyframe" } });
    expect(after.filter((k) => k.approved === true).length).toBe(keyframes.length - 1);
    expect(await prisma.job.count({ where: { projectId: s.projectId } })).toBe(before); // no video (or anything) started
    await expect(jobs.approveAllKeyframes(`someone-${randomUUID()}`, s.projectId)).rejects.toMatchObject({ status: 404 });
  });

  it("Redo makes a new take of one keyframe only and clears its approval; Cancel film stops everything", async () => {
    const s = await planned();
    await chat.approve(user, s.id);
    await imagesDone(s.projectId);
    const kf = await prisma.node.findFirstOrThrow({ where: { projectId: s.projectId, type: "shot_keyframe" } });
    const jobs = new JobsService(db, new ProviderRegistry("mock"));
    await jobs.setApproval(user, kf.id, true);
    const before = await prisma.job.count({ where: { projectId: s.projectId } });
    await jobs.redoKeyframe(user, kf.id, `redo-${randomUUID()}`);
    expect(await types(s.projectId, before)).toEqual(["shot_keyframe"]);
    const after = await prisma.node.findUniqueOrThrow({ where: { id: kf.id } });
    expect(after.approved).toBeNull();
    expect(after.seed).not.toBe(kf.seed);

    const c = await chat.cancel(user, s.id);
    expect(c.cancelled).toBe(1);
    const cancelled = await prisma.job.findFirstOrThrow({ where: { projectId: s.projectId, nodeId: kf.id }, orderBy: { createdAt: "desc" } });
    expect([cancelled.status, cancelled.error]).toEqual(["failed", "cancelled by user"]);
    expect((await prisma.node.findUniqueOrThrow({ where: { id: kf.id } })).status).toBe("failed");
    expect(await prisma.outbox.count({ where: { jobId: cancelled.id, status: "pending" } })).toBe(0);
  });
});

/** Round 2c: "never reject, ask instead": the former refusals of the session API, and the LLM is not called to ask. */
describe("never reject, ask instead (Round 2c)", () => {
  /** an LLM client that counts its calls (the preflight must cost 0 tokens) */
  const fixtures = new FixtureTransport(join(process.cwd(), "../../fixtures/llm"));
  let calls = 0;
  const counting = { client: new LlmClient({ name: "counting", complete: (req) => { calls++; return fixtures.complete(req); } }) } as LlmService;
  const chat2 = new QuickstartChatService(db, counting, new QuickstartService(db, counting), new JobsService(db, new ProviderRegistry("mock")), storage);

  it("an input contradiction (video voice vs a separate recording) is 200 + needsAnswer, nothing planned, no LLM call; the answer patches and plans", async () => {
    calls = 0;
    const s = await chat2.create(user, { text: "I talk in my room, then I'm in Tokyo.", aspect: "16:9", durationSec: 15, attachmentIds: [], concepts: false, inputs: { photos: ["p1"], video: { assetId: "v1", use: "full", durationSec: 20 }, audio: { mode: "continuous", assetId: "a1" } } });
    projects.push(s.projectId);
    expect(s.status).toBe("needs_answer");
    expect(s.needsAnswer!.map((q) => q.id)).toEqual(["inputs:two_voices"]);
    expect(calls).toBe(0);
    expect(await prisma.job.count({ where: { projectId: s.projectId } })).toBe(0);
    // "The video's voice": the recording is dropped from the inputs and planning starts
    const go = await chat2.answer(user, s.id, { questionId: "inputs:two_voices", option: 0 });
    expect(go.status).toBe("planning");
    expect(go.messages[0]!.inputs!.audio).toBeUndefined();
    await chat2.get(user, s.id);
    for (let i = 0; i < 200 && (await chat2.get(user, s.id)).status === "planning"; i++) await new Promise((r) => setTimeout(r, 50));
  });

  it("every former create refusal is a question: @handle not in the Library, a script longer than the film, the preset's aspect, a self-contradiction", async () => {
    calls = 0;
    const s = await chat2.create(user, { text: "@nobody-here walks at night under bright sunlight.", aspect: "16:9", durationSec: 15, attachmentIds: [], concepts: false, workflow: "social", inputs: { photos: ["p1"], script: Array.from({ length: 80 }, (_, k) => `w${k}`).join(" ") } });
    projects.push(s.projectId);
    expect(s.status).toBe("needs_answer");
    expect(s.needsAnswer!.map((q) => q.id)).toEqual(["preset:aspect", "script:too_long", "mention:nobody-here", "text:night_day"]);
    expect(calls).toBe(0);
    // answered one by one; the film is created only once nothing is left (here: the defaults)
    let now = s;
    for (let k = 0; k < 6 && now.status === "needs_answer"; k++) { const q = now.needsAnswer![0]!; now = await chat2.answer(user, s.id, { questionId: q.id, option: q.default ?? 0 }); }
    expect(now.status).toBe("planning");
    expect(now.aspect).toBe("9:16");
    expect(now.durationSec).toBe(35); // "Make it 35 s" for an 80-word script (32 s to say), within the social preset's 35 s
    expect(now.messages[0]!.text).toMatch(/^nobody-here walks/);
    for (let i = 0; i < 200 && (await chat2.get(user, s.id)).status === "planning"; i++) await new Promise((r) => setTimeout(r, 50));
  });

  it("all fine = straight to planning (no question)", async () => {
    const s = await chat2.create(user, { text: "A keeper relights an old lighthouse at dusk.", aspect: "16:9", durationSec: 15, attachmentIds: [], concepts: false });
    projects.push(s.projectId);
    expect(s.status).toBe("planning");
    expect(s.needsAnswer).toBeUndefined();
    for (let i = 0; i < 200 && (await chat2.get(user, s.id)).status === "planning"; i++) await new Promise((r) => setTimeout(r, 50));
  });

  it("a message while planning is queued (no 409) and applied after the plan", async () => {
    const s = await chat2.create(user, { text: "A keeper relights an old lighthouse at dusk.", aspect: "16:9", durationSec: 15, attachmentIds: [], concepts: false });
    projects.push(s.projectId);
    // while planning: queued (planning may already be over with the fixture planner; either way never a 409)
    const q = await chat2.message(user, s.id, { text: "Make the keeper older." });
    expect(q.messages.some((m) => m.text === "Make the keeper older.")).toBe(true);
    for (let i = 0; i < 400; i++) { const now = await chat2.get(user, s.id); if (now.status !== "planning" && !now.messages.some((m) => m.queued)) break; await new Promise((r) => setTimeout(r, 50)); }
    // while generating: queued (stored with queued: true), then applied once the film is done (here: no jobs left,
    // so the same request already finds it done and the queued message is planning)
    await prisma.quickstartSession.update({ where: { id: s.id }, data: { status: "generating" } });
    const g = await chat2.message(user, s.id, { text: "Make the sky stormy." });
    expect(g.status).toBe("planning");
    expect(g.messages.find((m) => m.text === "Make the sky stormy.")?.queued).toBeUndefined();
    let done = await chat2.get(user, s.id);
    for (let i = 0; i < 400; i++) {
      done = await chat2.get(user, s.id);
      if (done.status !== "planning" && !done.messages.some((m) => m.queued)) break;
      await new Promise((r) => setTimeout(r, 50));
    }
    expect(done.messages.some((m) => m.queued)).toBe(false);
    expect(done.messages.filter((m) => m.kind === "plan").length).toBe(3); // the first plan, then the two revisions
  });

  it("an older plan is re-planned automatically at approve (no 422)", async () => {
    const s = await chat2.create(user, { text: "A keeper relights an old lighthouse at dusk.", aspect: "16:9", durationSec: 15, attachmentIds: [], concepts: false });
    projects.push(s.projectId);
    for (let i = 0; i < 200 && (await chat2.get(user, s.id)).status === "planning"; i++) await new Promise((r) => setTimeout(r, 50));
    await prisma.quickstartSession.update({ where: { id: s.id }, data: { plan: { title: "old", shots: [{ nope: 1 }] } as never, status: "ready" } });
    const r = await chat2.approve(user, s.id);
    expect(r.status).toBe("planning");
    for (let i = 0; i < 200 && (await chat2.get(user, s.id)).status === "planning"; i++) await new Promise((r) => setTimeout(r, 50));
  });

  it("answers: an unknown question is 409, an owner-only answer by someone else is 403 (security stays a hard stop)", async () => {
    const s = await chat2.create(user, { text: "A walk at night under bright sunlight.", aspect: "16:9", durationSec: 15, attachmentIds: [], concepts: false });
    projects.push(s.projectId);
    await expect(chat2.answer(user, s.id, { questionId: "nope", option: 0 })).rejects.toMatchObject({ status: 409 });
    await expect(chat2.answer(user, s.id, { questionId: "text:night_day", option: 7 })).rejects.toMatchObject({ status: 422 });
    const messages = (await prisma.quickstartSession.findUniqueOrThrow({ where: { id: s.id } })).messages as unknown as { kind: string; questions?: unknown[]; stage?: string }[];
    messages.push({ kind: "question", stage: "approve", questions: [{ id: "money:preset", text: "x", options: [{ label: "Raise the cap", owner: true, patch: { approve: "cap" } }] }] } as never);
    await prisma.quickstartSession.update({ where: { id: s.id }, data: { messages: messages as never } });
    const prev = process.env.OWNER_USER_IDS;
    process.env.OWNER_USER_IDS = "someone-else";
    try { await expect(chat2.answer(user, s.id, { questionId: "money:preset", option: 0 })).rejects.toMatchObject({ status: 403 }); } finally { if (prev === undefined) delete process.env.OWNER_USER_IDS; else process.env.OWNER_USER_IDS = prev; }
  });
});

/** Leftovers L3: the card edits and Remake ask or queue instead of a 422 / 409 (DB + MinIO + local ffmpeg, $0). */
describe("never reject, ask instead (Leftovers L3: card edits, Remake)", () => {
  /** ffmpeg into a real file (a piped WAV has no length in its header) */
  const ffmpeg = async (args: string[], ext: string) => {
    const { execFile } = await import("node:child_process");
    const { promisify } = await import("node:util");
    const { mkdtemp, readFile, rm } = await import("node:fs/promises");
    const { tmpdir } = await import("node:os");
    const dir = await mkdtemp(join(tmpdir(), "l3-"));
    try {
      await promisify(execFile)("ffmpeg", ["-hide_banner", "-loglevel", "error", ...args, join(dir, `out.${ext}`)]);
      return await readFile(join(dir, `out.${ext}`));
    } finally { await rm(dir, { recursive: true, force: true }); }
  };
  /** A real file in storage, owned by the user, so the server measures it. */
  async function upload(kind: "audio" | "video", sec: number, consent = false) {
    const bytes = kind === "audio"
      ? await ffmpeg(["-f", "lavfi", "-i", `sine=frequency=440:duration=${sec}`], "wav")
      : await ffmpeg(["-f", "lavfi", "-i", `testsrc=size=160x120:rate=10:duration=${sec}`, "-pix_fmt", "yuv420p"], "mp4");
    const key = `uploads/${user}/l3-${randomUUID()}.${kind === "audio" ? "wav" : "mp4"}`;
    const mimeType = kind === "audio" ? "audio/wav" : "video/mp4";
    await storage.storage.put(key, bytes, mimeType);
    return prisma.userAsset.create({ data: { userId: user, storageKey: key, mimeType, sizeBytes: bytes.length, status: "ready", kind, ...(consent ? { consentAt: new Date() } : {}) } });
  }
  type PlanView = { plan: { shots: { id: string; spec?: { speech?: { inSec: number; outSec: number }; performance?: { inSec: number; outSec: number } } }[] } };
  const planCard = async (id: string) => [...(await chat.get(user, id)).messages].reverse().find((m) => m.kind === "plan" && !m.superseded)!;

  it("an edited plan that breaks a rule -> 200 needsAnswer on the plan card; nothing saved; Undo / Save it as it is / Fix it for me", async () => {
    const s = await planned();
    const broken = structuredClone(s.plan!) as NonNullable<typeof s.plan>;
    broken.shots[0]!.firstFrame = "She slowly turns to the sea";
    const r = await chat.editPlan(user, s.id, broken);
    expect(r.needsAnswer?.map((q) => q.id)).toEqual(["edit:plan"]);
    expect(r.needsAnswer![0]!.options.map((o) => o.label)).toEqual(["Fix it for me", "Save it as it is", "Undo my edit"]);
    expect(JSON.stringify(r.plan)).not.toContain("slowly turns"); // nothing saved until the user picks
    expect((await planCard(s.id)).questions?.some((q) => q.id === "edit:plan")).toBe(true);
    // Undo my edit: the question goes, the plan stays
    const undo = await chat.answer(user, s.id, { questionId: "edit:plan", option: 2 });
    expect(JSON.stringify(undo.plan)).not.toContain("slowly turns");
    expect((await planCard(s.id)).questions?.some((q) => q.id === "edit:plan") ?? false).toBe(false);
    // Save it as it is: saved, the problem marked on the card
    await chat.editPlan(user, s.id, broken);
    const kept = await chat.answer(user, s.id, { questionId: "edit:plan", option: 1 });
    expect(JSON.stringify(kept.plan)).toContain("slowly turns");
    expect((await planCard(s.id)).problems?.[0]).toMatch(/describes ongoing action/);
    // Fix it for me: re-planned from the edited plan (a follow-up)
    await chat.editPlan(user, s.id, broken);
    const fix = await chat.answer(user, s.id, { questionId: "edit:plan", option: 0 });
    expect(fix.status).toBe("planning");
    expect(fix.messages.some((m) => m.role === "user" && /^Keep my edits and fix this: shot .* describes ongoing action/.test(m.text ?? ""))).toBe(true);
    expect((await settle(s.id)).status).toBe("ready");
  });

  it("an edit that is not a plan at all -> a question, never a 422", async () => {
    const s = await planned();
    const r = await chat.editPlan(user, s.id, { title: 5 });
    expect(r.needsAnswer?.[0]).toMatchObject({ id: "edit:plan", options: [{ label: "Undo my edit" }, { label: "Keep editing" }] });
  });

  it("a voice line too long -> [Use the first 14 s] [Split it over this shot and the next]; the answer applies it; another user's file stays a 404", async () => {
    const s = await planned();
    const rec = await upload("audio", 20);
    const [first, second] = [...s.plan!.shots].sort((a, b) => a.order - b.order);
    const r = await chat.setShotSpeech(user, s.id, first!.id, { assetId: rec.id });
    expect(r.needsAnswer?.[0]).toMatchObject({ id: `edit:speech:${first!.id}`, text: "That line is 20 s; one shot speaks at most 14 s." });
    expect(r.needsAnswer![0]!.options.map((o) => o.label)).toEqual(["Use the first 14 s", "Split it over this shot and the next", "Set in / out"]);
    // Split: the line runs on over the next shot
    const split = (await chat.answer(user, s.id, { questionId: `edit:speech:${first!.id}`, option: 1 })) as unknown as PlanView;
    const sp = (id: string) => split.plan.shots.find((x) => x.id === id)!.spec?.speech;
    expect([sp(first!.id)?.inSec, sp(first!.id)?.outSec, sp(second!.id)?.inSec, sp(second!.id)?.outSec]).toEqual([0, 10, 10, 20]);
    // Use the first 14 s
    const again = await chat.setShotSpeech(user, s.id, first!.id, { assetId: rec.id, inSec: 2 });
    expect(again.needsAnswer).toBeDefined();
    const used = (await chat.answer(user, s.id, { questionId: `edit:speech:${first!.id}`, option: 0 })) as unknown as PlanView;
    expect(used.plan.shots.find((x) => x.id === first!.id)!.spec?.speech).toMatchObject({ inSec: 2, outSec: 16 });
    const other = await prisma.userAsset.create({ data: { userId: `someone-${randomUUID()}`, storageKey: "x", mimeType: "audio/wav", sizeBytes: 1, status: "ready", kind: "audio" } });
    await expect(chat.setShotSpeech(user, s.id, first!.id, { assetId: other.id })).rejects.toMatchObject({ status: 404 });
  });

  it("a performance video without consent -> [It's me, or I have their permission]: consent recorded, clip applied", async () => {
    const s = await planned();
    const vid = await upload("video", 6);
    const shot = s.plan!.shots[0]!;
    const r = await chat.setShotPerformance(user, s.id, shot.id, { assetId: vid.id });
    expect(r.needsAnswer?.[0]?.options.map((o) => o.label)).toEqual(["It's me, or I have their permission", "Pick another video"]);
    const ok = (await chat.answer(user, s.id, { questionId: `edit:performance:${shot.id}`, option: 0 })) as unknown as PlanView;
    expect(ok.plan.shots.find((x) => x.id === shot.id)!.spec?.performance).toMatchObject({ inSec: 0 });
    expect((await prisma.userAsset.findUniqueOrThrow({ where: { id: vid.id } })).consentAt).not.toBeNull();
  });

  it("Remake while generating is queued (never a 409) and starts when the take finishes; a second press adds nothing", async () => {
    const s = await planned();
    await chat.approve(user, s.id);
    const q = await chat.remake(user, s.id);
    expect(q).toMatchObject({ status: "generating", queued: true, jobs: 0, alreadyQueued: false });
    expect(q.messages.at(-1)).toMatchObject({ text: "Remake queued: new takes start when this take finishes.", remake: true, queued: true });
    expect(await chat.remake(user, s.id)).toMatchObject({ queued: true, alreadyQueued: true });
    const jobsBefore = await prisma.job.count({ where: { projectId: s.projectId } });
    await finishAll(s.projectId);
    const after = await chat.get(user, s.id); // generating -> done, then the queued Remake runs
    expect(after.status).toBe("generating");
    expect(after.messages.some((m) => m.remake && m.queued)).toBe(false);
    expect(after.messages.at(-1)?.text).toBe("Making new takes from the same plan and images.");
    const newJobs = await prisma.job.findMany({ where: { projectId: s.projectId }, orderBy: { createdAt: "asc" }, skip: jobsBefore, include: { node: true } });
    expect(newJobs.length).toBeGreaterThan(0);
    expect(newJobs.every((j) => j.node.type === "shot_video" || j.node.type === "final_film")).toBe(true);
  });
});

/** Kaggle removed (Shayan 2026-11-26): an older film that still names a Kaggle model moves to the default, said and recorded. */
describe("Kaggle removed: older projects map to the default model (never a crash, never silent)", () => {
  it("a Kaggle pick is shown on the session; its shot videos move to the default on the next jobs, the swap on each job record", async () => {
    const s = await planned();
    await chat.approve(user, s.id);
    await finishAll(s.projectId);
    expect((await chat.get(user, s.id)).status).toBe("done");
    // what a project from before the removal looks like
    await prisma.project.update({ where: { id: s.projectId }, data: { videoModelId: "kaggle:wan2.2-ti2v-5b" } });
    await prisma.node.updateMany({ where: { projectId: s.projectId, type: "shot_video" }, data: { modelId: "kaggle:wan2.2-ti2v-5b", provider: "kaggle" } });
    const before = await chat.get(user, s.id);
    expect(before.videoModelNote).toBe('video model "kaggle:wan2.2-ti2v-5b" is not available here (Kaggle was removed (2026-11-26)): pick another model');
    const jobsBefore = await prisma.job.count({ where: { projectId: s.projectId } });
    const r = await chat.remake(user, s.id);
    expect(r.jobs).toBeGreaterThan(0);
    const videos = await prisma.node.findMany({ where: { projectId: s.projectId, type: "shot_video" } });
    expect(videos.every((v) => v.modelId === "mock:video" && v.provider === "mock")).toBe(true); // this server's default (mock mode)
    expect((await prisma.project.findUniqueOrThrow({ where: { id: s.projectId } })).videoModelId).toBeNull();
    const newJobs = await prisma.job.findMany({ where: { projectId: s.projectId, kind: "generation" }, orderBy: { createdAt: "asc" }, skip: Math.max(0, jobsBefore - (await prisma.job.count({ where: { projectId: s.projectId, kind: "assembly" } }))) });
    const swapped = newJobs.filter((j) => (j.request as { modelSwap?: unknown } | null)?.modelSwap);
    expect(swapped.length).toBe(videos.length);
    expect(swapped[0]!.request).toMatchObject({ modelSwap: { from: "kaggle:wan2.2-ti2v-5b", to: "mock:video", reason: "Kaggle was removed (2026-11-26)" } });
    expect((await chat.get(user, s.id)).videoModelNote).toBeUndefined();
  });
});

/** Flow bug (INDUSTRY_GAP_1129 C): Films -> "New film" makes a named project first; the first message must plan in it. */
describe("a new session in the user's own project", () => {
  const idea = "A keeper relights an old lighthouse at dusk.";
  it("reuses the named empty project (no orphan), and keeps the old behaviour without one", async () => {
    const own = await prisma.project.create({ data: { userId: user, title: "My named film" } });
    projects.push(own.id);
    const before = await prisma.project.count({ where: { userId: user } });
    const s = await chat.create(user, { text: idea, aspect: "9:16", durationSec: 15, attachmentIds: [], concepts: false, projectId: own.id });
    expect(s.projectId).toBe(own.id);
    expect(await prisma.project.count({ where: { userId: user } })).toBe(before);
    expect((await prisma.project.findUniqueOrThrow({ where: { id: own.id } })).aspect).toBe("9:16");
    await settle(s.id);
    // a project that already has a session is not taken over: a new project, as before
    const again = await chat.create(user, { text: idea, aspect: "16:9", durationSec: 15, attachmentIds: [], concepts: false, projectId: own.id });
    projects.push(again.projectId);
    expect(again.projectId).not.toBe(own.id);
    await settle(again.id);
    // no project id: a new "Untitled film", as before
    const plain = await chat.create(user, { text: idea, aspect: "16:9", durationSec: 15, attachmentIds: [], concepts: false });
    projects.push(plain.projectId);
    expect(plain.projectId).not.toBe(own.id);
    await settle(plain.id);
  });

  it("someone else's project is refused (404) and gets no session", async () => {
    const other = `someone-${randomUUID()}`;
    await prisma.user.create({ data: { id: other, name: "Other" } });
    const theirs = await prisma.project.create({ data: { userId: other, title: "theirs" } });
    try {
      await expect(chat.create(user, { text: idea, aspect: "16:9", durationSec: 15, attachmentIds: [], concepts: false, projectId: theirs.id })).rejects.toMatchObject({ status: 404 });
      expect(await prisma.quickstartSession.count({ where: { projectId: theirs.id } })).toBe(0);
    } finally {
      await prisma.project.delete({ where: { id: theirs.id } });
      await prisma.user.delete({ where: { id: other } });
    }
  });
});
