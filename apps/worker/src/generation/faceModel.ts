/**
 * Trained face model in the keyframe flow (FACE_MODEL=1, off by default; Shayan 2026-11-26). After a person keyframe
 * passes its gate, if that person's actor has a READY face model (FaceModel.mainAssetKey = the character sheet's
 * params.referenceAssetKey), the face is checked against the actor's photos and, unless it is already a clear match,
 * repainted with the LoRA (face box only: Gemini's place, clothes and light stay). One more refine on a low score, then
 * the best-scoring frame is kept (the original included); still low = flagged, never a failed shot. Rules:
 * packages/shared/src/identity/faceModel.ts. Every refine is a fal ledger line; judge calls go through the LLM ledger.
 */
import { appendFalSpend, type FaceLora, type FalLoraFaceRefine } from "@frameloop/providers";
import { FACE_MATCH_PURPOSE, FACE_MATCH_SYSTEM, FaceMatchReplySchema, faceMatchPrompt, ledgerPath, QuotaExceededError, type LlmClient } from "@frameloop/llm";
import { afterRefine, ActorPhotosSchema, bestFace, FACE_MATCH_MAX_REFS, firstFaceStep, type FaceScore } from "@frameloop/shared";
import type { Deps } from "../deps";
import { JudgeQuotaError } from "./keyframeGate";

export type FaceJudge = (frame: Buffer, references: Buffer[]) => Promise<FaceScore>;

/** The Gemini face-match judge (purpose "face_match": minimal thinking, judge model). */
export function llmFaceJudge(llm: LlmClient, opts: { projectId?: string; model?: string; promptSuffix?: string } = {}): FaceJudge {
  return async (frame, references) => {
    const refs = references.slice(0, FACE_MATCH_MAX_REFS);
    const { value } = await llm.structured(FaceMatchReplySchema, {
      purpose: FACE_MATCH_PURPOSE,
      system: FACE_MATCH_SYSTEM,
      prompt: `${faceMatchPrompt(refs.length)}${opts.promptSuffix ?? ""}`,
      images: [frame, ...refs].map((data) => ({ mimeType: "image/png", data })),
      ...(opts.projectId ? { projectId: opts.projectId } : {}),
      ...(opts.model ? { model: opts.model } : {}),
    });
    return { faceFound: value.faceFound, similarity: value.similarity, ...(value.faceBox ? { faceBox: value.faceBox } : {}), reason: value.reason };
  };
}

export interface LinkedFaceModel { id: string; lora: FaceLora; references: Buffer[]; characterName: string }

/**
 * The ready face model for this keyframe's main person (the first person sheet whose user photo has one), with the
 * actor's photos (main first, then the extras) for the judge. Undefined = nothing to do.
 */
export async function linkedFaceModel(deps: Pick<Deps, "prisma" | "storage">, projectId: string, sheets: { name?: string | null; params: unknown }[]): Promise<LinkedFaceModel | undefined> {
  const keyed = sheets.map((s) => ({ s, key: (s.params as { referenceAssetKey?: string; kind?: string }).referenceAssetKey, kind: (s.params as { kind?: string }).kind ?? "person" })).filter((x) => x.key && x.kind === "person");
  if (!keyed.length) return undefined;
  const project = await deps.prisma.project.findUnique({ where: { id: projectId }, select: { userId: true } });
  if (!project) return undefined;
  const models = await deps.prisma.faceModel.findMany({ where: { userId: project.userId, status: "ready", mainAssetKey: { in: keyed.map((x) => x.key!) } }, orderBy: { createdAt: "desc" } });
  for (const x of keyed) {
    const m = models.find((f) => f.mainAssetKey === x.key && f.loraUrl);
    if (!m) continue;
    const item = await deps.prisma.libraryItem.findFirst({ where: { id: m.libraryItemId, userId: project.userId } });
    const extras = item ? (ActorPhotosSchema.safeParse(item.photos).data ?? []) : [];
    // front photos first (the judge compares best against a straight-on face)
    const order = [...extras].sort((a, b) => Number(b.angle === "front") - Number(a.angle === "front")).map((p) => p.assetId);
    const assets = order.length ? await deps.prisma.userAsset.findMany({ where: { userId: project.userId, id: { in: order }, status: "ready" } }) : [];
    const keys = [m.mainAssetKey, ...order.map((id) => assets.find((a) => a.id === id)?.storageKey).filter((k): k is string => !!k)].slice(0, FACE_MATCH_MAX_REFS);
    return { id: m.id, lora: { loraUrl: m.loraUrl!, triggerWord: m.triggerWord }, references: await Promise.all(keys.map((k) => deps.storage.get(k))), characterName: x.s.name ?? "" };
  }
  return undefined;
}

export interface FaceRefineRecord {
  faceModelId: string;
  original: FaceScore;
  passes: { similarity: number; faceFound: boolean; reason?: string; falJobId: string; costUsd: number }[];
  kept: "original" | number; // the original frame or refine pass n (1-based)
  similarity: number;
  flagged: boolean;
  why: string;
  judgeCalls: number;
  /** Leftovers L1: every judge model ran out of quota after a paid refine pass: that pass is not judged (not kept) */
  judgeQuota?: { afterPass: number; unjudged: { falJobId: string; costUsd: number }; message: string };
}

/**
 * The refine loop, with the judge and the refiner injected (tests use fakes). Returns the frame to keep and what happened.
 * `onSpend` is called once per paid refine pass (the caller writes the ledger line and adds it to the job's cost).
 */
export async function refineFace(args: { frame: Buffer; model: LinkedFaceModel; judge: FaceJudge; refiner: Pick<FalLoraFaceRefine, "refine">; seed: number; prompt?: string; onSpend?: (falJobId: string, usd: number) => void }): Promise<{ frame: Buffer; record: FaceRefineRecord }> {
  let judgeCalls = 1;
  const original = await args.judge(args.frame, args.model.references);
  const step = firstFaceStep(original);
  const base = { faceModelId: args.model.id, original, judgeCalls };
  if (step.action !== "refine") return { frame: args.frame, record: { ...base, passes: [], kept: "original", similarity: original.similarity, flagged: false, why: step.why } };
  const candidates: { frame: Buffer; score: FaceScore; kept: "original" | number }[] = [{ frame: args.frame, score: original, kept: "original" }];
  const passes: FaceRefineRecord["passes"] = [];
  let box = original.faceBox!;
  let judgeQuota: FaceRefineRecord["judgeQuota"];
  for (let pass = 1; ; pass++) {
    const r = await args.refiner.refine({ frame: args.frame, faceBox: box, lora: args.model.lora, seed: args.seed + pass - 1, ...(args.prompt ? { prompt: args.prompt } : {}) });
    args.onSpend?.(r.providerJobId, r.costUsd);
    let score: FaceScore;
    try {
      score = await args.judge(r.frame, args.model.references);
    } catch (err) {
      // the judge chain is out AFTER a paid pass: never wait (a resumed job would pay the refine again); the judged
      // frames decide, the unjudged pass is recorded and not kept
      if (!(err instanceof QuotaExceededError)) throw err;
      judgeQuota = { afterPass: pass, unjudged: { falJobId: r.providerJobId, costUsd: r.costUsd }, message: err.message.slice(0, 300) };
      break;
    }
    judgeCalls++;
    passes.push({ similarity: score.similarity, faceFound: score.faceFound, ...(score.reason ? { reason: score.reason } : {}), falJobId: r.providerJobId, costUsd: r.costUsd });
    candidates.push({ frame: r.frame, score, kept: pass });
    if (score.faceBox) box = score.faceBox;
    const next = afterRefine(score, pass);
    if (next !== "again") break;
  }
  const best = bestFace(candidates);
  const passed = afterRefine(best.score, Number.MAX_SAFE_INTEGER) === "pass";
  return {
    frame: best.frame,
    record: { ...base, judgeCalls, passes, kept: best.kept, similarity: best.score.similarity, flagged: !passed, why: passed ? `face matches (${best.score.similarity.toFixed(2)})` : `face still below the threshold after ${passes.length} refine pass(es) (best ${best.score.similarity.toFixed(2)})${judgeQuota ? `; judge out of quota after pass ${judgeQuota.afterPass} (not judged, not kept)` : ""}: flagged for review`, ...(judgeQuota ? { judgeQuota } : {}) },
  };
}

/** The worker's call site: link, refine, store the original next to the job, record spend. Never throws on a judge miss. */
export async function applyFaceModel(deps: Pick<Deps, "prisma" | "storage" | "llm" | "logger"> & { faceRefine?: Pick<FalLoraFaceRefine, "refine"> }, args: { jobId: string; projectId: string; planKey?: string | null; sheets: { name?: string | null; params: unknown }[]; frame: Buffer; seed: number; judgeModel?: string; onCost: (falJobId: string, usd: number) => void }): Promise<{ frame: Buffer; record?: FaceRefineRecord & { originalKey?: string } }> {
  if (!deps.faceRefine) return { frame: args.frame };
  const model = await linkedFaceModel(deps, args.projectId, args.sheets);
  if (!model) return { frame: args.frame };
  const chained = llmFaceJudge(deps.llm, { projectId: args.projectId, ...(args.judgeModel ? { model: args.judgeModel } : {}) });
  // Leftovers L1: face_match runs on the judge chain; every model out on the FIRST read (nothing paid in this step yet)
  // = JudgeQuotaError: the keyframe job waits like the other gate judges (the processor rethrows it)
  let first = true;
  const judge: FaceJudge = async (frame, refs) => {
    try { return await chained(frame, refs); } catch (err) {
      if (first && err instanceof QuotaExceededError) throw new JudgeQuotaError(`face check waiting for judge quota: ${err.message}`, err.retryAfterMs);
      throw err;
    } finally { first = false; }
  };
  const { frame, record } = await refineFace({
    frame: args.frame, model, judge, refiner: deps.faceRefine, seed: args.seed,
    onSpend: (falJobId, usd) => {
      args.onCost(falJobId, usd);
      try { appendFalSpend(ledgerPath(), { item: `face refine ${falJobId.slice(falJobId.indexOf("@") + 1)} shot ${args.planKey ?? "?"} (${args.jobId})`, costUsd: usd }); } catch (err) { deps.logger.warn({ err: (err as Error).message }, "fal ledger line not written"); }
    },
  });
  if (record.kept === "original") return { frame, record };
  // the untouched Gemini keyframe stays next to the job (the record names it), so a bad refine can be undone by hand
  const originalKey = `face-refine/${args.jobId}/original.png`;
  await deps.storage.put(originalKey, args.frame, "image/png");
  return { frame, record: { ...record, originalKey } };
}
