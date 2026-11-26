/**
 * Gap #10 at job time with a FAKE fal and an in-memory job store (no Postgres, no network, $0): the group is found from
 * the plan, the first shot makes ONE multi-shot call, the clip (ffmpeg: hard cuts) is split per shot, the second shot
 * keeps its part, a retake regenerates the whole group, and MULTI_SHOT off touches nothing. Fictional people only.
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { klingUsd, ProviderRegistry } from "@frameloop/providers";
import { resolveSpec, ShotListSchema } from "@frameloop/shared";
import { callMultiShot, multiShotDecision, multiShotFor, useMultiShotPart, type MsIo, type MsJob } from "./multiShot";

const dir = mkdtempSync(join(tmpdir(), "multishot-"));
process.env.SPEND_LEDGER_FILE = join(dir, "ledger.jsonl");
const KLING = "fal-ai/kling-video/v3/pro/image-to-video";

// the fake group clip: shot 1 red 3 s, shot 2 blue 4 s, a hard cut at 3 s (what a 2-shot Kling call returns)
const clip = join(dir, "group.mp4");
execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "color=c=red:s=320x180:r=24:d=3", "-f", "lavfi", "-i", "color=c=blue:s=320x180:r=24:d=4", "-filter_complex", "[0:v][1:v]concat=n=2:v=1:a=0[v]", "-map", "[v]", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-y", clip]);
const keyframePng = execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "color=c=orange:size=320x180", "-frames:v", "1", "-f", "image2pipe", "-vcodec", "png", "-"]);

function fakeFal() {
  const sent: { url: string; body: Record<string, unknown> }[] = [];
  const fetchFn = (async (url: string, init?: RequestInit) => {
    if (init?.method === "POST") {
      sent.push({ url, body: JSON.parse(String(init.body)) });
      return new Response(JSON.stringify({ request_id: `req-${sent.length}` }), { status: 200 });
    }
    if (url.endsWith("/status")) return new Response(JSON.stringify({ status: "COMPLETED" }), { status: 200 });
    return new Response(JSON.stringify({ video: { url: pathToFileURL(clip).href } }), { status: 200 });
  }) as unknown as typeof fetch;
  const registry = new ProviderRegistry("free", { paid: { fal: { key: "test-key", fetchFn }, draftModel: "bytedance/seedance-2.0/fast/image-to-video", finalModel: "bytedance/seedance-2.0/image-to-video", openai: { apiKey: "", model: "gpt-image-2", quality: "medium" } } });
  return { sent, registry };
}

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

type Row = Record<string, unknown> & { id: string };
/** Just enough of Prisma for multiShot.ts. */
function fakeDb() {
  const nodes: Row[] = [], jobs: Row[] = [], edges: { fromNodeId: string; toNodeId: string }[] = [];
  const store = new Map<string, Buffer>();
  let n = 0;
  const match = (row: Row, where: Record<string, unknown>) => Object.entries(where).every(([k, v]) => {
    if (v && typeof v === "object" && "in" in (v as object)) return ((v as { in: unknown[] }).in).includes(row[k]);
    return row[k] === v;
  });
  const prisma = {
    quickstartSession: { findFirst: async () => ({ plan }) },
    node: { findMany: async ({ where }: { where: Record<string, unknown> }) => nodes.filter((r) => match(r, where)) },
    edge: { findMany: async ({ where }: { where: { toNodeId: string } }) => edges.filter((e) => e.toNodeId === where.toNodeId).map((e) => ({ ...e, from: nodes.find((x) => x.id === e.fromNodeId)! })) },
    job: {
      findMany: async ({ where }: { where: Record<string, unknown> }) => [...jobs].reverse().filter((r) => match(r, where)),
      update: async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => Object.assign(jobs.find((j) => j.id === where.id)!, data),
      create: async ({ data }: { data: Record<string, unknown> }) => { const row = { id: `job-${++n}`, ...data } as Row; jobs.push(row); return row; },
    },
  };
  const storage = { get: async (k: string) => store.get(k)!, put: async (k: string, b: Buffer) => { store.set(k, b); } };
  const addNode = (row: Row) => { nodes.push(row); return row; };
  return { prisma, storage, store, nodes, jobs, edges, addNode };
}

function film(env = { MULTI_SHOT: "1" }) {
  const fal = fakeFal();
  const db = fakeDb();
  const spec = (i: number) => resolveSpec(plan, plan.shots[i]!);
  db.store.set("kf1.png", keyframePng);
  db.addNode({ id: "kf1", type: "shot_keyframe", outputKey: "kf1.png" });
  const video = (i: number, extra: Record<string, unknown> = {}) => db.addNode({ id: `v${i + 1}`, projectId: "p1", type: "shot_video", planKey: plan.shots[i]!.id, modelId: "fal:mix", seed: 10 + i, params: { motionPrompt: plan.shots[i]!.action, durationSec: plan.shots[i]!.durationSec, spec: spec(i), ...extra } });
  const nodes = [video(0), video(1), video(2)];
  db.edges.push({ fromNodeId: "kf1", toNodeId: "v1" });
  const deps = { prisma: db.prisma as never, storage: db.storage as never, registry: fal.registry };
  const job = (nodeId: string, over: Partial<MsJob> = {}): MsJob => {
    const row = { id: `j-${nodeId}-${db.jobs.length + 1}`, projectId: "p1", nodeId, inputHash: `h-${nodeId}`, idempotencyKey: `k-${nodeId}-${db.jobs.length}`, kind: "generation", provider: "fal:mix", startedAt: null, request: null, status: "running", estimateUsd: 0.5, ...over };
    db.jobs.push(row as Row);
    return row as MsJob;
  };
  const completed: { jobId: string; bytes: Buffer; costUsd?: number }[] = [];
  const io = (over: Partial<MsIo> = {}): MsIo => ({
    complete: async (jobId, o) => { completed.push({ jobId, bytes: o.bytes, costUsd: o.costUsd }); Object.assign(db.jobs.find((j) => j.id === jobId)!, { status: "succeeded" }); },
    hashes: async () => new Map(nodes.map((x) => [x.id, `h-${x.id}`])), room: async () => ({ ok: true, filmUsd: 1 }), cancelled: async () => false, log: () => undefined, ...over,
  });
  return { fal, db, deps, nodes, job, io, completed, env };
}
const node = (f: ReturnType<typeof film>, i: number) => ({ ...(f.nodes[i] as never as { id: string; type: string; planKey: string; modelId: string; params: unknown; seed: number }), projectId: "p1" });

describe("multi-shot at job time (fake fal)", () => {
  it("MULTI_SHOT off: nothing is read (no group, no DB call)", async () => {
    const f = film();
    const trap = new Proxy({}, { get: () => { throw new Error("touched with MULTI_SHOT off"); } });
    expect(await multiShotFor({ prisma: trap as never, storage: trap as never, registry: trap as never }, node(f, 0), {})).toBeUndefined();
  });

  it("groups s1+s2 (same kitchen, continues, both on Kling via fal:mix); s3 (the street) stays alone", async () => {
    const f = film();
    const g = await multiShotFor(f.deps, node(f, 0), f.env);
    expect(g?.group).toMatchObject({ id: "s1+s2", model: KLING, durations: [3, 4], totalSec: 7 });
    expect(g?.index).toBe(0);
    expect((await multiShotFor(f.deps, node(f, 1), f.env))?.index).toBe(1);
    expect(await multiShotFor(f.deps, node(f, 2), f.env)).toBeUndefined();
  });

  it("never across routes: a hero shot (fal:mix -> Seedance) does not join Kling shots", async () => {
    const f = film();
    (f.nodes[1]!.params as { spec: Record<string, unknown> }).spec.hero = true;
    expect(await multiShotFor(f.deps, node(f, 0), f.env)).toBeUndefined();
    expect(await multiShotFor(f.deps, node(f, 1), f.env)).toBeUndefined();
  });

  it("a speaking shot is never grouped", async () => {
    const f = film();
    (f.nodes[1]!.params as Record<string, unknown>).speech = { assetId: "a", inSec: 0, outSec: 2 };
    expect(await multiShotFor(f.deps, node(f, 0), f.env)).toBeUndefined();
  });

  it("first shot: ONE call, split per shot; the second shot waits, then keeps its part at $0", async () => {
    const f = film();
    const leader = f.job("v1");
    const follower = f.job("v2");
    const g1 = (await multiShotFor(f.deps, node(f, 0), f.env))!;
    const g2 = (await multiShotFor(f.deps, node(f, 1), f.env))!;
    expect((await multiShotDecision(f.deps, follower, g2)).kind).toBe("wait"); // the first shot is still being made
    const d = await multiShotDecision(f.deps, leader, g1);
    expect(d).toMatchObject({ kind: "call", retake: false });
    const r = await callMultiShot(f.deps, leader, d as never, f.io(), { size: { width: 1280, height: 720 } });
    expect(r).toEqual({ done: true });

    // one request, Kling multi_prompt with each shot's own seconds, the first keyframe as start image
    expect(f.fal.sent).toHaveLength(1);
    const body = f.fal.sent[0]!.body;
    expect(f.fal.sent[0]!.url).toBe(`https://queue.fal.run/${KLING}`);
    expect((body.multi_prompt as { duration: string }[]).map((m) => m.duration)).toEqual(["3", "4"]);
    expect(body).toMatchObject({ shot_type: "customize", duration: "7", start_image_url: `data:image/png;base64,${keyframePng.toString("base64")}` });

    // the record: group, the detected cut at ~3 s, a part per shot with that shot's input hash; the cost once, in the ledger
    const rec = (f.db.jobs.find((j) => j.id === leader.id)!.request as { multiShot: Record<string, unknown> }).multiShot;
    expect(rec).toMatchObject({ role: "call", groupId: "s1+s2", shots: ["s1", "s2"], model: KLING, index: 0, providerJobId: `req-1@${KLING}` });
    expect((rec.cuts as { at: number; source: string }[])[0]!.source).toBe("scene cut (ffmpeg)");
    expect((rec.cuts as { at: number }[])[0]!.at).toBeCloseTo(3, 1);
    expect((rec.parts as { nodeId: string; inputHash: string }[]).map((p) => [p.nodeId, p.inputHash])).toEqual([["v1", "h-v1"], ["v2", "h-v2"]]);
    expect(rec.actualUsd).toBeCloseTo(klingUsd(KLING, 7), 6);
    const ledger = readFileSync(process.env.SPEND_LEDGER_FILE!, "utf8").trim().split("\n").map((l) => JSON.parse(l));
    expect(ledger.at(-1)).toMatchObject({ app: "fal", jobUsd: klingUsd(KLING, 7) });
    expect(ledger.at(-1).item).toMatch(/multi-shot group s1\+s2 \(2 shots/);
    expect(f.completed[0]).toMatchObject({ jobId: leader.id, costUsd: klingUsd(KLING, 7) });

    // the second shot keeps its part ($0: the group's cost is on the call job)
    const d2 = await multiShotDecision(f.deps, follower, g2);
    expect(d2).toMatchObject({ kind: "use", callJobId: leader.id, index: 1 });
    await useMultiShotPart(f.deps, follower, d2 as never, f.io());
    expect(f.completed[1]).toMatchObject({ jobId: follower.id, costUsd: 0 });
    expect(f.completed[1]!.bytes.equals(f.db.store.get((rec.parts as { key: string }[])[1]!.key)!)).toBe(true);
    expect((f.db.jobs.find((j) => j.id === follower.id)!.request as { multiShot: unknown }).multiShot).toMatchObject({ role: "member", groupId: "s1+s2", callJobId: leader.id, costOn: leader.id });
    expect(f.fal.sent).toHaveLength(1); // still ONE paid call
  });

  it("a retake of the second shot regenerates the whole group; the first shot's new part is a take of its own node (not picked)", async () => {
    const f = film();
    f.job("v1", { status: "succeeded" });
    f.job("v2", { status: "succeeded" });
    const retake = f.job("v2", { inputHash: "h-v2-new" }); // a new seed = a new hash
    const g2 = (await multiShotFor(f.deps, node(f, 1), f.env))!;
    const d = await multiShotDecision(f.deps, retake, g2);
    expect(d).toMatchObject({ kind: "call", retake: true });
    await callMultiShot(f.deps, retake, d as never, f.io(), { size: { width: 1280, height: 720 } });
    expect(f.fal.sent).toHaveLength(1);
    const rec = (f.db.jobs.find((j) => j.id === retake.id)!.request as { multiShot: Record<string, unknown> }).multiShot;
    expect(rec.retakeNote).toBe("a retake of any shot in a group regenerates the whole group");
    const takes = rec.siblingTakes as { shotId: string; nodeId: string; jobId: string }[];
    expect(takes.map((t) => t.nodeId)).toEqual(["v1"]);
    const alt = f.db.jobs.find((j) => j.id === takes[0]!.jobId)!;
    expect(alt).toMatchObject({ nodeId: "v1", status: "succeeded", costUsd: 0, inputHash: "h-v1" });
    expect((alt.request as { multiShot: unknown }).multiShot).toMatchObject({ role: "sibling take", of: retake.id, regeneratedBy: "s2", kept: false });
    expect(f.completed.map((c) => c.jobId)).toEqual([retake.id]); // this job keeps ITS part (shot 2)
  });

  it("FILM_BUDGET_USD: a group call past the cap is not sent; the shot goes alone", async () => {
    const f = film();
    const leader = f.job("v1");
    const d = await multiShotDecision(f.deps, leader, (await multiShotFor(f.deps, node(f, 0), f.env))!);
    const r = await callMultiShot(f.deps, leader, d as never, f.io({ room: async () => ({ ok: false, filmUsd: 12.5 }) }), { size: { width: 1280, height: 720 } });
    expect(r).toMatchObject({ done: false, reason: expect.stringMatching(/FILM_BUDGET_USD/) });
    expect(f.fal.sent).toHaveLength(0);
  });

  it("the second shot goes alone when the first shot made no group clip", async () => {
    const f = film();
    f.job("v1", { status: "failed" });
    const follower = f.job("v2");
    const d = await multiShotDecision(f.deps, follower, (await multiShotFor(f.deps, node(f, 1), f.env))!);
    expect(d).toMatchObject({ kind: "solo", reason: expect.stringMatching(/no group clip/) });
  });
});
