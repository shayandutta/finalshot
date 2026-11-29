import type { Prisma } from "@frameloop/db";
import { MODAL_CONTAINER_USD_PER_SEC, MODAL_GEN_SEC_PER_CLIP_SEC, MODAL_MAX_CLIP_SEC, MODAL_OVERHEAD_SEC, type ModalVideoModel } from "@frameloop/providers";
import { geminiImageEstimateUsd, heroTierModel, VEO_DEFAULT_MODEL, veoCostUsd, veoDurationSec } from "@frameloop/llm";
import { faceRefineUsd, KLING_ELEMENT_LIMITS, KLING_ELEMENT_USD, KLING_MAX_ELEMENTS, KLING_VALUE_MODEL, klingSeconds, klingUsd, mixReferenceShot, premiumShot, SEEDANCE_REFERENCE_MODEL, type KlingModel } from "@frameloop/providers";
import { ActorPhotosSchema, faceModelOn, faceRefineEstimateUsd, lipSyncEstimateUsd, speakingShots, bestOfShot, capFor, findPlacePack, morphBridges, realismChecksForShot, renderRouteFor, veoAvailable, workflowPresetFor, GPT_IMAGE_INPUT_IMAGE_USD, GPT_IMAGE_USD, gptImageSize, refMediaFor, refVideoSecOf, resolveSpec, round4, seedanceDims, seedanceUsd, type PlanEstimate, type ShotList, setContinuityJudgeCalls, multiShotGroups, multiShotOn, speechForShot, aiVoiceUsd, altClipUsd, altRouteParams, shotUserRefs, h3RefTokens, h3Seconds, h3Usd, H3_MAX_R2V_MODEL, H3_TURBO_I2V_MODEL, renderAspect, falImagesUsd } from "@frameloop/shared";

import { aiVoiceShotsLipSync, pendingLines } from "./aiVoice";
import { filmUsdFromRates, spendRates, type BridgeEstimate, type VeoEstimate } from "./spendRates";

type Db = Prisma.TransactionClient;
export type VideoFamily = "fal" | "modal" | "other";

/**
 * A film's wall time ~ fixed start-up + one "round" per batch of live shots rendered in parallel.
 * Ambient shots are living stills (seconds, local) and add nothing.
 * Modal Wan2.2 (bake-off 2026-11-20): one warm H100 renders clips one after another (~2.2 min per
 * 5 s clip at 720p), after ~1 min of keyframes and a ~2 min cold start.
 */
const MODEL: Record<VideoFamily, { fixed: number; perRound: number; parallel: number }> = {
  fal: { fixed: 1.5, perRound: 1.2, parallel: 4 },
  modal: { fixed: 3, perRound: 2.2, parallel: 1 },
  other: { fixed: 0.5, perRound: 0.2, parallel: 4 },
};
const rounds = (family: VideoFamily, liveShots: number) => Math.ceil(Math.max(0, liveShots) / MODEL[family].parallel);

export function familyOf(modelId: string): VideoFamily {
  return modelId.startsWith("fal:") ? "fal" : modelId.startsWith("modal:") ? "modal" : "other";
}

/**
 * Minutes for a film with `liveShots` real clips. The fixed part comes from our own last 10 finished
 * films on the same provider (first job -> film assembled, minus their rounds), else the default.
 */
export async function etaMinutes(db: Db, family: VideoFamily, liveShots: number): Promise<{ minutes: number; basis: "history" | "default"; runs: number }> {
  const m = MODEL[family];
  const films = await db.job.findMany({
    where: { kind: "assembly", status: "succeeded", finishedAt: { not: null } },
    orderBy: { finishedAt: "desc" }, take: 40, select: { projectId: true, finishedAt: true },
  });
  const fixed: number[] = [];
  for (const f of films) {
    if (fixed.length >= 10) break;
    const videos = await db.job.findMany({
      where: { projectId: f.projectId, kind: "generation", node: { type: "shot_video" } },
      select: { provider: true, nodeId: true, request: true },
    });
    const real = videos.filter((v) => familyOf(v.provider) === family);
    if (!real.length) continue;
    // a clean run only: no failed or retried shot (a retry includes the user's own waiting time)
    if (real.length !== new Set(real.map((v) => v.nodeId)).size) continue;
    if (await db.job.count({ where: { projectId: f.projectId, kind: "generation", status: "failed" } })) continue;
    const first = await db.job.findFirst({ where: { projectId: f.projectId }, orderBy: { createdAt: "asc" }, select: { createdAt: true } });
    const wall = (f.finishedAt!.getTime() - first!.createdAt.getTime()) / 60_000;
    const shots = new Set(real.map((v) => v.nodeId)).size;
    if (wall > 0) fixed.push(Math.max(0.5, wall - m.perRound * rounds(family, shots)));
  }
  const base = fixed.length ? fixed.sort((a, b) => a - b)[Math.floor(fixed.length / 2)]! : m.fixed;
  const minutes = Math.max(1, Math.round(base + m.perRound * rounds(family, liveShots)));
  return { minutes, basis: fixed.length ? "history" : "default", runs: fixed.length };
}

/** $ before approve, from the plan alone (paid: gpt-image-2 refs + keyframes, Seedance draft per shot). */

export function planUsd(plan: ShotList, aspect: string, paid: { draftModel: string } | null): number {
  if (!paid) return 0;
  const img = GPT_IMAGE_USD[gptImageSize(aspect)] ?? 0.079;
  const refs = (plan.characters.length + plan.locations.length) * img;
  const keyframes = plan.shots.reduce((s, x) => s + img + (x.characterIds.length + (x.locationId ? 1 : 0)) * GPT_IMAGE_INPUT_IMAGE_USD, 0);
  const { width, height } = seedanceDims("480p", aspect);
  const videos = plan.shots.reduce((s, x) => s + seedanceUsd(paid.draftModel, width, height, Math.max(4, x.durationSec)), 0);
  return round4(refs + keyframes + videos);
}

/**
 * Seedance $ for every shot of a plan on `model` (Fast = 480p, else 720p; fal bills 4 s minimum per clip).
 * Gap #10 (MULTI_SHOT=1, off by default): a multi-shot group is priced as ONE call (its total seconds on its model), the
 * same groups the worker makes (shared multiShotGroups; speaking shots and shots with reference media are never grouped).
 */
export function falClipsUsd(plan: ShotList, aspect: string, model: string, env: Record<string, string | undefined> = process.env): number {
  // GAPS_1126 #1: reference-to-video also bills the reference video seconds the shot sends (the same refMedia the graph sets)
  // H3 (2026-11-29): requested seconds x rate at 768P (+ r2v reference tokens: the planned image refs + the start frame
  // + the motion video seconds, as the adapter estimates them)
  const h3 = (m: string, sec: number, shotId?: string) => {
    const shot = shotId ? plan.shots.find((s) => s.id === shotId) : undefined;
    const userRefs = shot ? shotUserRefs(plan, shot.id) : [];
    const refMedia = shot && m === H3_MAX_R2V_MODEL ? refMediaFor(plan, shot.id, true) : undefined;
    const videoSec = refMedia?.videos?.length ? refVideoSecOf({ refMedia: { videos: refMedia.videos } }) : 0;
    const tokens = m === H3_MAX_R2V_MODEL ? h3RefTokens({ images: userRefs.filter((k) => k !== "video").length, startFrame: true, videoSec, aspect: renderAspect(aspect) }) : 0;
    return h3Usd(m, "768P", h3Seconds(sec), tokens);
  };
  const seedance = (m: string, sec: number, shotId?: string) => {
    const { width, height } = seedanceDims(m.includes("/fast/") ? "480p" : "720p", aspect);
    const refMedia = shotId ? refMediaFor(plan, shotId, m === SEEDANCE_REFERENCE_MODEL) : undefined;
    return seedanceUsd(m, width, height, Math.min(15, Math.max(4, Math.round(sec))), { inputVideoSec: refMedia ? refVideoSecOf({ refMedia }) : 0 });
  };
  const one = (m: string, sec: number, shotId?: string) => (m.startsWith("fal-ai/kling-video/") ? klingUsd(m, klingSeconds(m as KlingModel, sec)) : m.startsWith("minimax/") ? h3(m, sec, shotId) : seedance(m, sec, shotId));
  // "best value": the same per-shot pick as the worker (FalMixAdapter.pick); "cheapest" (h3): FalH3Adapter.pick
  const modelOf = (x: ShotList["shots"][number]) => {
    if (model === "h3") return shotUserRefs(plan, x.id).length ? H3_MAX_R2V_MODEL : H3_TURBO_I2V_MODEL;
    if (model !== "mix") return model;
    let spec: Record<string, unknown> | undefined;
    try { spec = resolveSpec(plan, x) as unknown as Record<string, unknown>; } catch { spec = undefined; }
    // Leftovers L1: a premium shot with the user's motion reference video goes to reference-to-video (its seconds billed)
    if (mixReferenceShot({ spec, refMedia: refMediaFor(plan, x.id, true) })) return SEEDANCE_REFERENCE_MODEL;
    return premiumShot({ spec }) ? MIX_PREMIUM_MODEL : KLING_VALUE_MODEL;
  };
  const perShot = (s: number, x: ShotList["shots"][number]) => s + (model !== "mix" && model !== "h3" ? one(model, x.durationSec, x.id) : one(modelOf(x), x.durationSec, x.id));
  if (!multiShotOn(env)) return round4(plan.shots.reduce(perShot, 0));
  const groups = multiShotGroups(plan, (x) => {
    const shot = plan.shots.find((s) => s.id === x.id)!;
    if (speechForShot(plan, shot.id) || refMediaFor(plan, shot.id, modelOf(shot) === SEEDANCE_REFERENCE_MODEL)) return undefined;
    if (model === "h3") return undefined; // H3 has no multi-shot input in our code: never grouped (as the worker)
    return modelOf(shot);
  });
  const grouped = new Set(groups.flatMap((g) => g.shotIds));
  return round4(plan.shots.filter((x) => !grouped.has(x.id)).reduce(perShot, 0) + groups.reduce((t, g) => t + one(g.model, g.totalSec), 0));
}
/** The "best value" route's hero model (FalMixAdapter's premium side: SEEDANCE_FINAL_MODEL's default). */
export const MIX_PREMIUM_MODEL = "bytedance/seedance-2.0/image-to-video";

/**
 * Modal $ for a plan, as billed: every live clip's generation (capped at 5 s) + one cold start +
 * the idle minute after the last clip. Paid from the user's own Modal account.
 */
export function modalUsd(plan: ShotList, model: ModalVideoModel): number {
  const live = plan.shots; // every shot is a video clip (ambient included)
  if (!live.length) return 0;
  const gen = live.reduce((s, x) => s + Math.min(x.durationSec, MODAL_MAX_CLIP_SEC) * MODAL_GEN_SEC_PER_CLIP_SEC[model], 0);
  return round4((gen + MODAL_OVERHEAD_SEC[model]) * MODAL_CONTAINER_USD_PER_SEC);
}

/** `videoModelId`: the model the shot videos will use (defaultModel("shot_video", project pick)). */
export async function planEstimate(db: Db, plan: ShotList, aspect: string, mode: string, draftModel: string, videoModelId: string, env: Record<string, string | undefined> = process.env): Promise<PlanEstimate> {
  const est = await planEstimateClips(db, plan, aspect, mode, draftModel, videoModelId, env);
  // lip-sync stream: every speaking shot is lip-synced on fal (only with FAL_KEY: without it the line is voice-over)
  const lips = mode === "mock" ? 0 : lipSyncPlanUsd(plan, env);
  // GAPS_1126 #9: the AI voice (TTS characters, every pending line once; cached lines cost $0, so this errs high) and the
  // lip sync of its talking shots (with FAL_KEY), priced before approve like the user's own recordings
  const voice = mode === "mock" ? 0 : aiVoicePlanUsd(plan, env);
  const base = lips + voice ? { ...est, usd: round4(est.usd + lips + voice), free: false } : est;
  // trained face model (FACE_MODEL=1): the face-refine passes + face-match judge calls on each linked person's keyframes
  const face = mode === "mock" ? 0 : await faceModelUsd(db, plan, env);
  // gap #14: Kling Elements on Kling shots ($0 per element: fal states no element charge, UNVERIFIED; priced here so a
  // future price lands in the estimate)
  const elements = mode === "mock" ? 0 : (await klingElementsEstimate(db, plan, videoModelId, env)).usd;
  // gaps #19 / #20: world-edit and performance-transfer shots (an upper bound: the generated clip stays priced as the fallback)
  const alt = mode === "mock" ? 0 : altRoutesEstimate(plan, env).usd;
  const extra = round4(face + elements + alt);
  return extra > 0 ? { ...base, usd: round4(base.usd + extra), free: false } : base;
}

/**
 * gap #14: the Kling shots that will carry identity elements (the worker's apps/worker/src/generation/identityElements.ts
 * rules): FAL_KEY set, KLING_ELEMENTS != 0, the shot on Kling 3 (the Kling pick, or fal:mix's value side), and a
 * character whose reference photo is a Library actor's main photo with >= 2 consented ready photos (main + 1 more).
 * Elements per shot are capped at KLING_MAX_ELEMENTS. Never throws (an error = 0 elements).
 */
export async function klingElementsEstimate(db: Pick<Db, "userAsset" | "libraryItem">, plan: Pick<ShotList, "references" | "shots"> & Partial<ShotList>, videoModelId: string, env: Record<string, string | undefined> = process.env): Promise<{ shots: number; elements: number; usd: number }> {
  const zero = { shots: 0, elements: 0, usd: 0 };
  if (!env.FAL_KEY || env.KLING_ELEMENTS === "0" || !videoModelId.startsWith("fal:")) return zero;
  const model = videoModelId.slice("fal:".length);
  const onKling = (shot: ShotList["shots"][number]) => {
    if (model === "mix") {
      let spec: Record<string, unknown> | undefined;
      try { spec = resolveSpec(plan as ShotList, shot) as unknown as Record<string, unknown>; } catch { spec = undefined; }
      return !premiumShot({ spec }) && KLING_VALUE_MODEL.includes("/v3/");
    }
    return model.startsWith("fal-ai/kling-video/") && model.includes("/v3/");
  };
  const refs = plan.references.filter((r) => r.role === "character" && r.targetId);
  if (!refs.length) return zero;
  try {
    const linked = new Set<string>();
    for (const r of refs) {
      const item = await db.libraryItem.findFirst({ where: { kind: "actor", assetId: r.assetId }, select: { userId: true, assetId: true, photos: true } });
      if (!item) continue;
      const ids = [item.assetId, ...(ActorPhotosSchema.safeParse(item.photos).data ?? []).map((p) => p.assetId)];
      const ok = await db.userAsset.findMany({ where: { userId: item.userId, id: { in: ids }, status: "ready", kind: "image", consentAt: { not: null } }, select: { id: true } });
      if (ok.some((a) => a.id === item.assetId) && ok.length >= KLING_ELEMENT_LIMITS.minImages) linked.add(r.targetId!);
    }
    let shots = 0, elements = 0;
    for (const shot of plan.shots) {
      const n = Math.min(KLING_MAX_ELEMENTS, shot.characterIds.filter((id) => linked.has(id)).length);
      if (!n || !onKling(shot)) continue;
      shots++;
      elements += n;
    }
    return { shots, elements, usd: round4(elements * KLING_ELEMENT_USD) };
  } catch {
    return zero;
  }
}

/** Keyframes of shots with a person whose actor has a READY face model (FaceModel.mainAssetKey = the reference photo). */
export async function faceModelShots(db: Pick<Db, "faceModel">, plan: Pick<ShotList, "references" | "shots">, env: Record<string, string | undefined> = process.env): Promise<number> {
  if (!faceModelOn(env)) return 0;
  const refs = plan.references.filter((r) => r.role === "character" && r.targetId);
  if (!refs.length) return 0;
  const ready = await db.faceModel.findMany({ where: { status: "ready", mainAssetKey: { in: refs.map((r) => r.assetKey) } }, select: { mainAssetKey: true } });
  const targets = new Set(refs.filter((r) => ready.some((m) => m.mainAssetKey === r.assetKey)).map((r) => r.targetId!));
  return plan.shots.filter((s) => s.characterIds.some((id) => targets.has(id))).length;
}

/** $ of the face-model passes: per linked keyframe, ~1.5 refines of a 2K Gemini frame + their judge calls (NOT MEASURED). */
export async function faceModelUsd(db: Pick<Db, "faceModel">, plan: Pick<ShotList, "references" | "shots">, env: Record<string, string | undefined> = process.env): Promise<number> {
  const shots = await faceModelShots(db, plan, env);
  return round4(shots * faceRefineEstimateUsd(faceRefineUsd(2048, 1152)));
}

/** GAPS_1126 #9: the AI voice's $ before approve: TTS of the lines not yet rendered + lip sync of their talking shots. */
export function aiVoicePlanUsd(plan: ShotList, env: Record<string, string | undefined> = process.env): number {
  if (!plan.aiVoice) return 0;
  return round4(aiVoiceTtsUsd(plan, env) + (env.FAL_KEY ? aiVoiceShotsLipSync(plan, lipSyncEstimateUsd) : 0));
}

/** The AI voice's speech alone (TTS of the lines not yet rendered): spent at Approve, before any keyframe. */
export function aiVoiceTtsUsd(plan: ShotList, env: Record<string, string | undefined> = process.env): number {
  if (!plan.aiVoice) return 0;
  const pending = new Set(pendingLines(plan));
  return round4(aiVoiceUsd({ ...plan.aiVoice, lines: plan.aiVoice.lines.filter((l) => pending.has(l)) }, env.ELEVENLABS_TTS_MODEL || undefined));
}

/**
 * gaps #19 / #20: the shots that take the world-edit route (WORLD_EDIT=1, M1 world-B shots, Kling O1 Edit $0.168/s) or
 * the performance route (PERFORMANCE_TRANSFER=1, a shot with the user's clip, Kling 3 Motion Control $0.126/s), as the
 * graph sets them (videoParams). Only with FAL_KEY (the worker has no provider without it). Pure.
 */
export function altRoutesEstimate(plan: ShotList, env: Record<string, string | undefined> = process.env): { worldEditShots: number; performanceShots: number; usd: number } {
  if (!env.FAL_KEY) return { worldEditShots: 0, performanceShots: 0, usd: 0 };
  let worldEditShots = 0, performanceShots = 0, usd = 0;
  for (const s of plan.shots) {
    const params = altRouteParams(plan, s.id, env);
    if (params.worldEdit) worldEditShots++;
    if (params.performance) performanceShots++;
    usd += altClipUsd(params);
  }
  return { worldEditShots, performanceShots, usd: round4(usd) };
}

/** Lip sync $ for a plan: each speaking shot's clip (>= its length) at the vendor pickLipSync would choose. */
export function lipSyncPlanUsd(plan: ShotList, env: Record<string, string | undefined> = process.env): number {
  if (!env.FAL_KEY) return 0;
  return round4(speakingShots(plan).reduce((t, x) => t + lipSyncEstimateUsd(Math.max(plan.shots.find((s) => s.id === x.shotId)?.durationSec ?? 5, 2)), 0));
}

async function planEstimateClips(db: Db, plan: ShotList, aspect: string, mode: string, draftModel: string, videoModelId: string, env: Record<string, string | undefined>): Promise<PlanEstimate> {
  const live = plan.shots.length; // every shot is a video clip (ambient included)
  const family = mode === "mock" ? "other" : familyOf(videoModelId);
  const eta = await etaMinutes(db, family, live);
  // Modal: averages of what films really cost (ledger + job records, cached), never below the container-seconds floor
  // A1: the Veo clips (the plan's workflow preset, or PREMIUM_VIDEO) are priced as Veo seconds x the Vertex price (the
  // Wan floor then counts only the clips left on Wan)
  if (family === "modal") {
    const veo = veoEstimate(plan, env);
    // B4: best-of-2 makes the hero + big-move shots twice: the estimate counts the extra takes
    const twice = bestOfShots(plan, env);
    const wanShots = plan.shots.filter((s) => !(veo && (veo.shots === "all" || veo.shots.has(s.id))));
    const wanPlan = { ...plan, shots: [...wanShots, ...wanShots.filter((s) => twice.has(s.id))] };
    const bridges = bridgeEstimate(plan, env);
    const images = geminiImagesUsd(plan, env);
    const rates = await spendRates(db);
    // WORKFLOWS_PLAN Phase 6: the preset's realism reads (crowd / traffic / signs), one judge call each per keyframe try
    const realism = realismJudgeCalls(plan) * rates.judgeCallUsd;
    // gap #8: the set-continuity read, one judge call per keyframe try of a shot with an earlier shot in its set
    const setCheck = setContinuityJudgeCalls(plan) * rates.judgeCallUsd;
    return { usd: round4(Math.max(modalUsd(wanPlan, videoModelId.slice("modal:".length) as ModalVideoModel), filmUsdFromRates(plan, rates, veo, twice, bridges, images)) + realism + setCheck), free: false, ...eta };
  }
  const paid = family === "fal";
  // free mode + a Seedance pick: Gemini keyframes (when on) + Seedance clips at the picked model
  // cheap setup (2026-11-29): an H3 / mix film's stills are fal images (falImagesUsd, the worker's falImageRoute) when FAL_KEY is set
  if (paid && mode !== "paid") return { usd: round4(falClipsUsd(plan, aspect, videoModelId.slice("fal:".length), env) + (falImagesUsd(plan, videoModelId, { ...env, PROVIDER_MODE: mode }) ?? geminiImagesUsd(plan, env) ?? 0)), free: false, ...eta };
  return { usd: planUsd(plan, aspect, paid ? { draftModel } : null), free: !paid, ...eta };
}

/**
 * WORKFLOWS_PLAN Phase 6: how many realism judge calls the plan's keyframes make: per shot, the checks its preset lists
 * that apply there (realismChecksForShot: crowd where people are around, traffic + signs outdoors in a place with a
 * pack), x REALISM_TRIES for gate redraws. Flash, ~$0.003-0.005 per call (NOT MEASURED). 0 for every preset but the
 * transition film.
 */
export const REALISM_TRIES = 1.5; // NOT MEASURED: a planning constant (half the keyframes redraw once)
export function realismJudgeCalls(plan: ShotList): number {
  const listed = workflowPresetFor(plan).frameChecks;
  let calls = 0;
  for (const s of plan.shots) {
    const loc = plan.locations.find((l) => l.id === s.locationId);
    const pack = loc ? findPlacePack(`${loc.name} ${loc.description}`) ?? plan.placePack : undefined;
    calls += realismChecksForShot(listed, { ...(loc?.interior !== undefined ? { interior: loc.interior } : {}), ...(loc?.crowd ? { crowd: true } : {}), people: s.characterIds.length, ...(pack ? { pack } : {}) }).length;
  }
  return calls * REALISM_TRIES;
}

/**
 * WORKFLOWS_PLAN Phase 2 (fixes "prices Gemini keyframes as klein"): with KEYFRAME_ENGINE=gemini on Vertex (the
 * worker's geminiImageAdapterFromEnv), every portrait, plate and keyframe is a Gemini image, priced from its token
 * estimate (geminiImageEstimateUsd at 2K: ~$0.158 for gemini-3-pro-image with 2 refs) x a redraw factor; the ledger's
 * klein median ($0.006) is only right for klein. Undefined = klein (the spend rates price it).
 */
export const GEMINI_KEYFRAME_REDRAWS = 1.25; // NOT MEASURED: a planning constant for gate redraws (Phase 7 restates it from the ledger)
export function geminiImagesUsd(plan: Pick<ShotList, "shots" | "characters" | "locations"> & { subjects?: unknown[] }, env: Record<string, string | undefined> = process.env): number | undefined {
  if ((env.KEYFRAME_ENGINE ?? "").trim().toLowerCase() !== "gemini" || !veoAvailable(env)) return undefined;
  const model = (env.GEMINI_IMAGE_MODEL ?? "gemini-3-pro-image").trim();
  const refs = plan.characters.length + plan.locations.length + (plan.subjects?.length ?? 0);
  const refUsd = refs * geminiImageEstimateUsd(model, 0, "2K");
  const shotUsd = plan.shots.reduce((s, x) => s + geminiImageEstimateUsd(model, x.characterIds.length + (x.subjectIds?.length ?? 0) + (x.locationId ? 1 : 0), "2K"), 0);
  return round4((refUsd + shotUsd) * GEMINI_KEYFRAME_REDRAWS);
}

/**
 * Portal film item 3: the bridge clips the worker will make (the same route as the worker: renderRouteFor), priced on
 * Veo (Veo seconds, 4 s, x the Vertex price; first + last frame is billed like any Veo clip: NOT MEASURED on an
 * invoice) or counted as Wan FLF clips. Undefined when bridges are off.
 */
export function bridgeEstimate(plan: ShotList, env: Record<string, string | undefined> = process.env): BridgeEstimate | undefined {
  const route = renderRouteFor(plan, env);
  const engine = route.bridges;
  const list = engine ? morphBridges(plan) : [];
  if (!list.length) return undefined;
  if (engine === "wan") return { veoUsd: 0, wanClips: list.length };
  const base = { model: env.VEO_MODEL || VEO_DEFAULT_MODEL, resolution: env.VEO_RESOLUTION === "1080p" ? "1080p" as const : "720p" as const };
  // the preset's bridge tier (the transition film's switch on full Veo), as the worker submits it
  const t = heroTierModel(plan.style === "transition" ? route.bridgeTier : "fast", base);
  const usdPerSec = veoCostUsd(t.model, 1, t.resolution, env.VEO_AUDIO === "1");
  return { veoUsd: list.reduce((a, b) => a + veoDurationSec(b.sec) * usdPerSec, 0), wanClips: 0 };
}

/** B4: the shots made twice (the route's best-of: BEST_OF or the preset; hero flag or a Part 8 big move), as the worker. */
export function bestOfShots(plan: ShotList, env: Record<string, string | undefined> = process.env): Set<string> {
  const ids = new Set<string>();
  for (const s of plan.shots) {
    try { if (bestOfShot(env, resolveSpec(plan, s))) ids.add(s.id); } catch { /* an unresolvable shot gets one take */ }
  }
  return ids;
}

/**
 * Which shots the worker will render on Veo: the plan's workflow preset with the env overrides (renderRouteFor, the same
 * call the worker makes), priced from the Veo table (VEO_MODEL / VEO_RESOLUTION, audio per VEO_AUDIO). Hero = the
 * resolved spec's hero flag; its tier and a veo-full preset's shot tier are priced at full Veo 3.1.
 */
export function veoEstimate(plan: ShotList, env: Record<string, string | undefined> = process.env): VeoEstimate | undefined {
  const route = renderRouteFor(plan, env);
  if (route.veo === "off") return undefined;
  const base = { model: env.VEO_MODEL || VEO_DEFAULT_MODEL, resolution: env.VEO_RESOLUTION === "1080p" ? "1080p" as const : "720p" as const };
  const s = heroTierModel(route.shotTier, base);
  const usdPerSec = veoCostUsd(s.model, 1, s.resolution, env.VEO_AUDIO === "1");
  // B5: a full / full1080 hero tier prices the hero close-up at full Veo 3.1
  const tier = route.heroTier;
  const t = heroTierModel(tier, base);
  const heroUsdPerSec = veoCostUsd(t.model, 1, t.resolution, env.VEO_AUDIO === "1");
  const heroIds = (): Set<string> => {
    const ids = new Set<string>();
    for (const sh of plan.shots) {
      try { if (resolveSpec(plan, sh).hero) ids.add(sh.id); } catch { /* an unresolvable shot stays on Wan */ }
    }
    return ids;
  };
  const heroes = heroIds();
  return { shots: route.veo === "all" ? "all" : heroes, usdPerSec, durationSec: veoDurationSec, ...(tier !== route.shotTier ? { hero: { ids: heroes, usdPerSec: heroUsdPerSec } } : {}) };
}

/**
 * WORKFLOWS_PLAN §2.4: a run above its preset's cap is refused before anything is queued. The cap scales with the
 * film's length (capFor). A free estimate (mock / klein-free paths) never trips it. Pure: undefined = within the cap.
 */
export function presetCapProblem(plan: Pick<ShotList, "workflow" | "style" | "adLook">, durationSec: number, estimate: Pick<PlanEstimate, "usd" | "free">): string | undefined {
  if (estimate.free || !(estimate.usd > 0)) return undefined;
  const preset = workflowPresetFor(plan);
  const cap = capFor(preset, durationSec);
  if (estimate.usd <= cap) return undefined;
  return `This ${preset.label.toLowerCase()} is estimated at ~$${estimate.usd.toFixed(2)}, above its $${cap.toFixed(2)} cap for ${durationSec} s. Shorten the film or remove shots, then approve again.`;
}

