import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { FixtureTransport, LlmClient, QuotaExceededError, type LlmTransport } from "@frameloop/llm";
import type { FaceScore } from "@frameloop/shared";
import { applyFaceModel, linkedFaceModel, llmFaceJudge, refineFace, type LinkedFaceModel } from "./faceModel";
import { JudgeQuotaError } from "./keyframeGate";

const fixtures = join(process.cwd(), "../../fixtures/llm");
const box = { x: 0.4, y: 0.2, w: 0.2, h: 0.3 };
const model: LinkedFaceModel = { id: "fm1", lora: { loraUrl: "https://x/lora.safetensors", triggerWord: "fsqwert" }, references: [Buffer.from("ref1"), Buffer.from("ref2")], characterName: "Maya" };

/** A judge answering from a queue of scores; a refiner returning tagged frames. */
function fakes(scores: FaceScore[]) {
  const judged: string[] = [];
  const judge = vi.fn(async (frame: Buffer) => { judged.push(frame.toString()); return scores.shift() ?? { faceFound: true, similarity: 0.5, faceBox: box }; });
  let n = 0;
  const refiner = { refine: vi.fn(async (i: { seed?: number }) => ({ frame: Buffer.from(`refined-${++n}`), costUsd: 0.035, providerJobId: `req-${n}@fal-ai/flux-lora/inpainting`, seed: i.seed })) };
  return { judge, refiner, judged };
}

describe("refineFace (the face-model loop)", () => {
  it("a clear match is kept as it is: no refine, no spend", async () => {
    const f = fakes([{ faceFound: true, similarity: 0.95, faceBox: box }]);
    const spend = vi.fn();
    const r = await refineFace({ frame: Buffer.from("orig"), model, judge: f.judge, refiner: f.refiner, seed: 1, onSpend: spend });
    expect(r.frame.toString()).toBe("orig");
    expect(r.record.kept).toBe("original");
    expect(f.refiner.refine).not.toHaveBeenCalled();
    expect(spend).not.toHaveBeenCalled();
  });
  it("no visible face: skipped, nothing paid", async () => {
    const f = fakes([{ faceFound: false, similarity: 0 }]);
    const r = await refineFace({ frame: Buffer.from("orig"), model, judge: f.judge, refiner: f.refiner, seed: 1 });
    expect(r.record.why).toMatch(/no face/);
    expect(f.refiner.refine).not.toHaveBeenCalled();
  });
  it("one refine that passes: the repainted frame is kept, the spend reported once, the mask from the judge's box", async () => {
    const f = fakes([{ faceFound: true, similarity: 0.6, faceBox: box }, { faceFound: true, similarity: 0.84, faceBox: box }]);
    const spend = vi.fn();
    const r = await refineFace({ frame: Buffer.from("orig"), model, judge: f.judge, refiner: f.refiner, seed: 10, onSpend: spend });
    expect(r.frame.toString()).toBe("refined-1");
    expect(r.record).toMatchObject({ kept: 1, flagged: false, similarity: 0.84, judgeCalls: 2 });
    expect(f.refiner.refine).toHaveBeenCalledWith(expect.objectContaining({ faceBox: box, lora: model.lora, seed: 10 }));
    expect(spend).toHaveBeenCalledTimes(1);
    expect(spend).toHaveBeenCalledWith("req-1@fal-ai/flux-lora/inpainting", 0.035);
  });
  it("low twice: ONE redraw (another seed), the best frame kept, flagged; never a third paid pass", async () => {
    const f = fakes([{ faceFound: true, similarity: 0.5, faceBox: box }, { faceFound: true, similarity: 0.62, faceBox: box }, { faceFound: true, similarity: 0.58, faceBox: box }]);
    const r = await refineFace({ frame: Buffer.from("orig"), model, judge: f.judge, refiner: f.refiner, seed: 10 });
    expect(f.refiner.refine).toHaveBeenCalledTimes(2);
    expect(f.refiner.refine.mock.calls[1]![0]).toMatchObject({ seed: 11 });
    expect(r.frame.toString()).toBe("refined-1");
    expect(r.record).toMatchObject({ kept: 1, flagged: true, similarity: 0.62 });
    expect(r.record.why).toMatch(/flagged/);
  });
  it("a refine that made it worse: the original is kept", async () => {
    const f = fakes([{ faceFound: true, similarity: 0.7, faceBox: box }, { faceFound: true, similarity: 0.4, faceBox: box }, { faceFound: true, similarity: 0.5, faceBox: box }]);
    const r = await refineFace({ frame: Buffer.from("orig"), model, judge: f.judge, refiner: f.refiner, seed: 1 });
    expect(r.frame.toString()).toBe("orig");
    expect(r.record.kept).toBe("original");
    expect(r.record.flagged).toBe(true);
  });
});

describe("llmFaceJudge (Gemini face match, fixtures)", () => {
  function judgeFrom(name: string) {
    const inner = new FixtureTransport(fixtures);
    const calls: { purpose: string; images: number }[] = [];
    const t: LlmTransport = { name: "fixture", complete: (req) => { calls.push({ purpose: req.purpose, images: req.images?.length ?? 0 }); return inner.complete({ ...req, prompt: `${req.prompt} [fixture:${name}]` }); } };
    return { llm: new LlmClient(t), calls };
  }
  it("frame + up to 4 references; reads the box and the score", async () => {
    const { llm, calls } = judgeFrom("default");
    const s = await llmFaceJudge(llm)(Buffer.from("f"), Array.from({ length: 6 }, (_, i) => Buffer.from(`r${i}`)));
    expect(s).toMatchObject({ faceFound: true, similarity: 0.86, faceBox: { x: 0.42, y: 0.18, w: 0.16, h: 0.24 } });
    expect(calls[0]).toEqual({ purpose: "face_match", images: 5 });
  });
  it("no face", async () => {
    const s = await llmFaceJudge(judgeFrom("noface").llm)(Buffer.from("f"), [Buffer.from("r")]);
    expect(s.faceFound).toBe(false);
  });
});

describe("linkedFaceModel / applyFaceModel (fake prisma + storage)", () => {
  const prisma = (models: unknown[]) => ({
    project: { findUnique: vi.fn(async () => ({ userId: "u1" })) },
    faceModel: { findMany: vi.fn(async () => models) },
    libraryItem: { findFirst: vi.fn(async () => ({ id: "item1", photos: [{ assetId: "a2", angle: "three_quarter_left", expression: "neutral" }, { assetId: "a3", angle: "front", expression: "smiling" }] })) },
    userAsset: { findMany: vi.fn(async () => [{ id: "a2", storageKey: "k2" }, { id: "a3", storageKey: "k3" }]) },
  });
  const storage = { get: vi.fn(async (k: string) => Buffer.from(k)), put: vi.fn(async () => {}) };
  const sheets = [{ name: "Maya", params: { kind: "person", referenceAssetKey: "k1" } }, { name: "Can", params: { kind: "product", referenceAssetKey: "kp" } }];
  const ready = { id: "fm1", libraryItemId: "item1", mainAssetKey: "k1", loraUrl: "https://x/lora", triggerWord: "fsqwert", status: "ready" };

  it("links the person's ready model by the reference photo key; references: main photo, then front ones first", async () => {
    const p = prisma([ready]);
    const m = await linkedFaceModel({ prisma: p as never, storage: storage as never }, "proj", sheets);
    expect(m?.lora).toEqual({ loraUrl: "https://x/lora", triggerWord: "fsqwert" });
    expect(m?.references.map((b) => b.toString())).toEqual(["k1", "k3", "k2"]);
    expect(p.faceModel.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { userId: "u1", status: "ready", mainAssetKey: { in: ["k1"] } } }));
  });
  it("no ready model -> nothing happens (no judge call, frame unchanged)", async () => {
    const llm = { structured: vi.fn() };
    const r = await applyFaceModel({ prisma: prisma([]) as never, storage: storage as never, llm: llm as never, logger: { warn: vi.fn() } as never, faceRefine: { refine: vi.fn() } }, { jobId: "j", projectId: "p", sheets, frame: Buffer.from("orig"), seed: 1, onCost: vi.fn() });
    expect(r.frame.toString()).toBe("orig");
    expect(r.record).toBeUndefined();
    expect(llm.structured).not.toHaveBeenCalled();
  });
});

describe("Leftovers L1: face_match on the judge chain, quota", () => {
  const out = () => new QuotaExceededError("waiting for judge quota: flash, flash-lite are all out", 60_000);
  it("every judge model out on the first read: JudgeQuotaError (the keyframe waits), nothing paid", async () => {
    const p = {
      project: { findUnique: vi.fn(async () => ({ userId: "u1" })) },
      faceModel: { findMany: vi.fn(async () => [{ id: "fm1", libraryItemId: "item1", mainAssetKey: "k1", loraUrl: "https://x/lora", triggerWord: "fsqwert", status: "ready" }]) },
      libraryItem: { findFirst: vi.fn(async () => null) },
      userAsset: { findMany: vi.fn(async () => []) },
    };
    const llm = { structured: vi.fn(async () => { throw out(); }) };
    const refine = vi.fn();
    const err = await applyFaceModel({ prisma: p as never, storage: { get: vi.fn(async (k: string) => Buffer.from(k)), put: vi.fn() } as never, llm: llm as never, logger: { warn: vi.fn() } as never, faceRefine: { refine } }, { jobId: "j", projectId: "p", sheets: [{ name: "Maya", params: { kind: "person", referenceAssetKey: "k1" } }], frame: Buffer.from("orig"), seed: 1, onCost: vi.fn() }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(JudgeQuotaError);
    expect((err as Error).message).toMatch(/face check waiting for judge quota/);
    expect((err as JudgeQuotaError).retryAfterMs).toBe(60_000);
    expect(refine).not.toHaveBeenCalled();
  });
  it("out AFTER a paid refine: no wait (the refine would be paid again), the judged frames decide, the pass is recorded unjudged", async () => {
    const f = fakes([{ faceFound: true, similarity: 0.6, faceBox: box }]);
    let calls = 0;
    const judge = vi.fn(async (frame: Buffer, refs: Buffer[]) => { if (++calls > 1) throw out(); return f.judge(frame, refs); });
    const r = await refineFace({ frame: Buffer.from("orig"), model, judge, refiner: f.refiner, seed: 1 });
    expect(f.refiner.refine).toHaveBeenCalledTimes(1);
    expect(r.frame.toString()).toBe("orig");
    expect(r.record).toMatchObject({ kept: "original", flagged: true, judgeQuota: { afterPass: 1, unjudged: { falJobId: "req-1@fal-ai/flux-lora/inpainting", costUsd: 0.035 } } });
    expect(r.record.why).toMatch(/judge out of quota after pass 1/);
  });
});
