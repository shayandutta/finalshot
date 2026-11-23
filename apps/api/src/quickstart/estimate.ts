import type { Prisma } from "@frameloop/db";
import { MODAL_CONTAINER_USD_PER_SEC, MODAL_GEN_SEC_PER_CLIP_SEC, MODAL_MAX_CLIP_SEC, MODAL_OVERHEAD_SEC, type ModalVideoModel } from "@frameloop/providers";
import { heroTier, heroTierModel, premiumVideoMode, VEO_DEFAULT_MODEL, veoCostUsd, veoDurationSec } from "@frameloop/llm";
import { bestOfShot, bridgeEngine, morphBridges, GPT_IMAGE_INPUT_IMAGE_USD, GPT_IMAGE_USD, gptImageSize, resolveSpec, round4, seedanceDims, seedanceUsd, type PlanEstimate, type ShotList } from "@frameloop/shared";

import { filmUsdFromRates, spendRates, type BridgeEstimate, type VeoEstimate } from "./spendRates";

type Db = Prisma.TransactionClient;
export type VideoFamily = "kaggle" | "fal" | "modal" | "other";

/**
 * A film's wall time ~ fixed start-up + one "round" per batch of live shots rendered in parallel.
 * Kaggle FastWan, measured 2026-11-20: 4 shots in 7.3 min, 3 in 7.7, 1 in 7.4 on 2 T4s (setup ~3.5 min
 * + ~1.2 min per pair of clips), plus ~1 min of keyframes before Kaggle starts. Ambient shots are
 * living stills (seconds, local) and add nothing.
 * Modal Wan2.2 (bake-off 2026-11-20): one warm H100 renders clips one after another (~2.2 min per
 * 5 s clip at 720p), after ~1 min of keyframes and a ~2 min cold start.
 */
const MODEL: Record<VideoFamily, { fixed: number; perRound: number; parallel: number }> = {
  kaggle: { fixed: 6, perRound: 1.2, parallel: 2 },
  fal: { fixed: 1.5, perRound: 1.2, parallel: 4 },
  modal: { fixed: 3, perRound: 2.2, parallel: 1 },
  other: { fixed: 0.5, perRound: 0.2, parallel: 4 },
};
const rounds = (family: VideoFamily, liveShots: number) => Math.ceil(Math.max(0, liveShots) / MODEL[family].parallel);

export function familyOf(modelId: string): VideoFamily {
  return modelId.startsWith("kaggle:") ? "kaggle" : modelId.startsWith("fal:") ? "fal" : modelId.startsWith("modal:") ? "modal" : "other";
}

/**
 * Minutes for a film with `liveShots` real clips. The fixed part comes from our own last 10 finished
 * films on the same provider (first job -> film assembled, minus their rounds), else the default.
 * Kaggle history only counts FastWan runs (request.steps = 3): the old 30-step Wan took 40+ min and
 * would make every estimate wrong.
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
    if (family === "kaggle" && !real.some((v) => (v.request as { steps?: number } | null)?.steps === 3)) continue; // FastWan only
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
export async function planEstimate(db: Db, plan: ShotList, aspect: string, mode: string, draftModel: string, videoModelId: string): Promise<PlanEstimate> {
  const live = plan.shots.length; // every shot is a video clip (ambient included)
  const family = mode === "mock" ? "other" : familyOf(videoModelId);
  const eta = await etaMinutes(db, family, live);
  // Modal: averages of what films really cost (ledger + job records, cached), never below the container-seconds floor
  // A1: with PREMIUM_VIDEO=all|hero the Veo clips are priced as Veo seconds x the Vertex price (the Wan floor then
  // counts only the clips left on Wan)
  if (family === "modal") {
    const veo = veoEstimate(plan);
    // B4: BEST_OF=2 makes the hero + big-move shots twice: the estimate counts the extra takes
    const twice = bestOfShots(plan);
    const wanShots = plan.shots.filter((s) => !(veo && (veo.shots === "all" || veo.shots.has(s.id))));
    const wanPlan = { ...plan, shots: [...wanShots, ...wanShots.filter((s) => twice.has(s.id))] };
    const bridges = bridgeEstimate(plan);
    return { usd: Math.max(modalUsd(wanPlan, videoModelId.slice("modal:".length) as ModalVideoModel), filmUsdFromRates(plan, await spendRates(db), veo, twice, bridges)), free: false, ...eta };
  }
  const paid = family === "fal";
  return { usd: planUsd(plan, aspect, paid ? { draftModel } : null), free: !paid, ...eta };
}

/**
 * Portal film item 3: the bridge clips the worker will make (same env as the API's graph: bridgeEngine), priced on Veo
 * (Veo seconds, 4 s, x the Vertex price; first + last frame is billed like any Veo clip: NOT MEASURED on an invoice) or
 * counted as Wan FLF clips. Undefined when bridges are off.
 */
export function bridgeEstimate(plan: ShotList, env: Record<string, string | undefined> = process.env): BridgeEstimate | undefined {
  const engine = bridgeEngine(env);
  const list = engine ? morphBridges(plan) : [];
  if (!list.length) return undefined;
  if (engine === "wan") return { veoUsd: 0, wanClips: list.length };
  const base = { model: env.VEO_MODEL || VEO_DEFAULT_MODEL, resolution: env.VEO_RESOLUTION === "1080p" ? "1080p" as const : "720p" as const };
  const usdPerSec = veoCostUsd(base.model, 1, base.resolution, env.VEO_AUDIO === "1");
  return { veoUsd: list.reduce((a, b) => a + veoDurationSec(b.sec) * usdPerSec, 0), wanClips: 0 };
}

/** B4: the shots BEST_OF=2 makes twice (the resolved spec's hero flag or a Part 8 big move), same env as the worker. */
export function bestOfShots(plan: ShotList, env: Record<string, string | undefined> = process.env): Set<string> {
  const ids = new Set<string>();
  for (const s of plan.shots) {
    try { if (bestOfShot(env, resolveSpec(plan, s))) ids.add(s.id); } catch { /* an unresolvable shot gets one take */ }
  }
  return ids;
}

/**
 * Which shots the worker will render on Veo (same env as the worker: PREMIUM_VIDEO / PREMIUM_HERO + GEMINI_BACKEND),
 * priced from the Veo table (VEO_MODEL / VEO_RESOLUTION, audio per VEO_AUDIO). Hero = the resolved spec's hero flag.
 */
export function veoEstimate(plan: ShotList, env: Record<string, string | undefined> = process.env): VeoEstimate | undefined {
  const mode = premiumVideoMode(env);
  if (mode === "off") return undefined;
  const base = { model: env.VEO_MODEL || VEO_DEFAULT_MODEL, resolution: env.VEO_RESOLUTION === "1080p" ? "1080p" as const : "720p" as const };
  const usdPerSec = veoCostUsd(base.model, 1, base.resolution, env.VEO_AUDIO === "1");
  // B5: HERO_TIER=full|full1080 prices the hero close-up at full Veo 3.1
  const tier = heroTier(env);
  const t = heroTierModel(tier, base);
  const heroUsdPerSec = veoCostUsd(t.model, 1, t.resolution, env.VEO_AUDIO === "1");
  const heroIds = (): Set<string> => {
    const ids = new Set<string>();
    for (const s of plan.shots) {
      try { if (resolveSpec(plan, s).hero) ids.add(s.id); } catch { /* an unresolvable shot stays on Wan */ }
    }
    return ids;
  };
  const heroes = heroIds();
  return { shots: mode === "all" ? "all" : heroes, usdPerSec, durationSec: veoDurationSec, ...(tier !== "fast" ? { hero: { ids: heroes, usdPerSec: heroUsdPerSec } } : {}) };
}
