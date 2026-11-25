import { existsSync, readFileSync, statSync } from "node:fs";
import type { Prisma } from "@frameloop/db";
import { ledgerPath } from "@frameloop/llm";
import { round4, type ShotList } from "@frameloop/shared";

type Db = Prisma.TransactionClient;

/**
 * Film estimate from what films really cost (Shayan 2026-11-23: the old Modal-seconds estimate said ~$1.05 for a 6-shot
 * film, too low). Averages come from the spend ledger (out/spend/ledger.jsonl) and the job records; each rate falls
 * back to a constant when there is no data, and says which (basis).
 */
export interface SpendRates {
  keyframeUsd: number; // one image job (keyframe or reference), gate retries included
  clipColdUsd: number; // a clip that paid its container start
  clipWarmUsd: number; // a clip on a warm container
  judgeCallUsd: number; // one Vertex judge call (continuity / face_check / reference)
  planUsd: number; // all planner calls for one plan (Vertex + Claude)
  guardFactor: number; // guard meter $ / job-reported $ (idle minutes, cold loads the jobs do not report)
  basis: Record<"keyframe" | "clipCold" | "clipWarm" | "judge" | "plan" | "guard", "ledger" | "jobs" | "default">;
  samples: Record<"keyframe" | "clipCold" | "clipWarm" | "judge" | "plan" | "guard", number>;
}

/** Constants when there is no data: klein $0.006/image (STATUS §8), a cold 720p Wan clip $0.45 (CLAUDE.md), a warm
 * 5 s Wan clip 5 x 25 s x $0.00123/s (modalVideo.ts), a flash judge call ~$0.002 and a plan ~$0.05 (NOT MEASURED). */
export const DEFAULT_RATES = { keyframeUsd: 0.006, clipColdUsd: 0.45, clipWarmUsd: 0.154, judgeCallUsd: 0.002, planUsd: 0.05, guardFactor: 1 } as const;
/** Judge calls per shot: keyframe gate ~2 (a retry on half the shots, count + gaze), clip check 1, plus a retake's check
 * on some: NOT MEASURED, a planning constant. */
export const JUDGE_CALLS_PER_SHOT = 4;
const JUDGE = new Set(["continuity", "face_check", "reference"]);
const PLANNER = new Set(["shotlist", "story", "script", "concepts", "concept_judge", "fixplan", "refselect", "screenplay"]);
/** Planner calls more than this far apart belong to different plans. */
const PLAN_GAP_MS = 15 * 60_000;

export interface LedgerLine { time: string; app: string; item: string; guardUsd: number | null; jobUsd: number | null }
export interface ClipJob { projectId: string; usd: number; finishedAt: Date }

/** Medians, not means: one eval batch of many plans in a row, or a cancelled film, must not set the price. */
const median = (xs: number[]) => { const s = [...xs].sort((a, b) => a - b), m = s.length >> 1; return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2; };
const purposeOf = (item: string) => /^([a-z_]+)\b/.exec(item)?.[1] ?? "";

/** Pure: the rates from ledger lines + job records (image jobs' $, clip jobs' $ with their project and finish time). */
export function computeRates(lines: LedgerLine[], jobs: { images: number[]; clips: ClipJob[] }): SpendRates {
  const basis = {} as SpendRates["basis"], samples = {} as SpendRates["samples"];
  const set = <K extends keyof SpendRates["basis"]>(k: K, xs: number[], dflt: number, src: "ledger" | "jobs"): number => {
    samples[k] = xs.length;
    basis[k] = xs.length ? src : "default";
    return xs.length ? median(xs) : dflt;
  };
  // guard / job ratio on the video app's lines that have both (clamped 1..3: a cancelled film reports little job $)
  const both = lines.filter((l) => l.app === "frameloop-video" && (l.guardUsd ?? 0) > 0 && (l.jobUsd ?? 0) > 0);
  const g = both.reduce((s, l) => s + l.guardUsd!, 0), j = both.reduce((s, l) => s + l.jobUsd!, 0);
  samples.guard = both.length;
  basis.guard = both.length ? "ledger" : "default";
  const guardFactor = both.length && j > 0 ? Math.min(3, Math.max(1, g / j)) : DEFAULT_RATES.guardFactor;

  const judgeCalls = lines.filter((l) => l.app === "vertex" && JUDGE.has(purposeOf(l.item)) && (l.jobUsd ?? 0) > 0).map((l) => l.jobUsd!);
  // plans: planner calls (Vertex + Claude) grouped by time
  const planner = lines.filter((l) => (l.app === "vertex" || l.app === "anthropic") && PLANNER.has(purposeOf(l.item)) && (l.jobUsd ?? 0) > 0)
    .map((l) => ({ t: Date.parse(l.time), usd: l.jobUsd! })).filter((x) => Number.isFinite(x.t)).sort((a, b) => a.t - b.t);
  const plans: number[] = [];
  let last = -Infinity;
  for (const p of planner) {
    if (p.t - last > PLAN_GAP_MS) plans.push(0);
    plans[plans.length - 1]! += p.usd;
    last = p.t;
  }
  // clips: the first clip to finish in each project paid the container start (cold), the rest ran warm
  const byProject = new Map<string, ClipJob[]>();
  for (const c of jobs.clips) byProject.set(c.projectId, [...(byProject.get(c.projectId) ?? []), c]);
  const cold: number[] = [], warm: number[] = [];
  for (const cs of byProject.values()) cs.sort((a, b) => a.finishedAt.getTime() - b.finishedAt.getTime()).forEach((c, i) => (i ? warm : cold).push(c.usd));

  return {
    keyframeUsd: set("keyframe", jobs.images, DEFAULT_RATES.keyframeUsd, "jobs") * (jobs.images.length ? guardFactor : 1),
    clipColdUsd: set("clipCold", cold, DEFAULT_RATES.clipColdUsd, "jobs") * (cold.length ? guardFactor : 1),
    clipWarmUsd: set("clipWarm", warm, DEFAULT_RATES.clipWarmUsd, "jobs") * (warm.length ? guardFactor : 1),
    judgeCallUsd: set("judge", judgeCalls, DEFAULT_RATES.judgeCallUsd, "ledger"),
    planUsd: set("plan", plans, DEFAULT_RATES.planUsd, "ledger"),
    guardFactor, basis, samples,
  };
}

/**
 * The Veo part of an estimate (A1): which shots render on Veo ("all", or the hero shot ids) and its $ per second (Vertex
 * price table, veoCostUsd). A Veo clip is 4, 6 or 8 s (veoDurationSec), paid in full; the editor trims it.
 */
export interface VeoEstimate { shots: "all" | ReadonlySet<string>; usdPerSec: number; durationSec: (shotSec: number) => number; /** B5: the hero close-up on HERO_TIER full/full1080 */ hero?: { ids: ReadonlySet<string>; usdPerSec: number } }

/** Portal film item 3: the bridge clips of an estimate ($ on Veo, count on Wan). */
export interface BridgeEstimate { veoUsd: number; wanClips: number }

/**
 * Pure: a film's $ from the rates: the plan, every reference and keyframe image, one cold clip + warm ones, the judge.
 * With `veo`, the Veo shots are priced as Veo seconds x Veo price instead of Wan clips (the Wan cold start is paid only
 * when at least one clip stays on Wan).
 */
export function filmUsdFromRates(plan: Pick<ShotList, "shots" | "characters" | "locations"> & { subjects?: unknown[] }, r: SpendRates, veo?: VeoEstimate, extraTakes?: ReadonlySet<string>, bridges?: BridgeEstimate, imagesUsd?: number): number {
  const shots = plan.shots.length;
  if (!shots) return 0;
  const refs = plan.characters.length + plan.locations.length + (plan.subjects?.length ?? 0);
  // imagesUsd: the Gemini image engine prices its own images (geminiImagesUsd); else the measured klein rate
  const images = imagesUsd ?? (refs + shots) * r.keyframeUsd;
  const isVeo = (s: { id?: string }) => !!veo && (veo.shots === "all" || veo.shots.has(s.id ?? ""));
  // B4 best-of-2: a shot in extraTakes is made twice (its second take on the same route) and its clip judged twice
  const twice = plan.shots.filter((s) => extraTakes?.has((s as { id?: string }).id ?? ""));
  const all = [...plan.shots, ...twice] as { id?: string; durationSec: number }[];
  const onVeo = all.filter(isVeo);
  const wan = all.length - onVeo.length;
  const veoUsd = onVeo.reduce((a, s) => a + veo!.durationSec(s.durationSec) * (veo!.hero?.ids.has(s.id ?? "") ? veo!.hero.usdPerSec : veo!.usdPerSec), 0);
  // portal film item 3: bridge clips (Veo first + last frame: its 4 s x the Veo price; Wan FLF: a warm clip each)
  const bridgeUsd = (bridges?.veoUsd ?? 0) + (bridges?.wanClips ?? 0) * (wan ? r.clipWarmUsd : r.clipColdUsd);
  const clips = (wan ? r.clipColdUsd + (wan - 1) * r.clipWarmUsd : 0) + veoUsd + bridgeUsd;
  const judge = (shots * JUDGE_CALLS_PER_SHOT + twice.length + refs) * r.judgeCallUsd;
  return round4(r.planUsd + images + clips + judge);
}

/** The ledger's lines (bad lines skipped). */
export function readLedger(file: string): LedgerLine[] {
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf8").split("\n").flatMap((l) => {
    if (!l.trim()) return [];
    try { return [JSON.parse(l) as LedgerLine]; } catch { return []; }
  });
}

/** How long computed rates are reused (the ledger is re-read sooner when its size changes). */
export const RATES_TTL_MS = 10 * 60_000;
let cache: { at: number; ledgerSize: number; rates: SpendRates } | undefined;
export const clearRatesCache = () => { cache = undefined; };

/** The rates, cached: at most one ledger read + two job queries per 10 min (or when the ledger grows). */
export async function spendRates(db: Db, now = Date.now(), file?: string): Promise<SpendRates> {
  let path: string | undefined;
  try { path = file ?? ledgerPath(); } catch { path = undefined; }
  const size = path && existsSync(path) ? statSync(path).size : 0;
  if (cache && now - cache.at < RATES_TTL_MS && cache.ledgerSize === size) return cache.rates;
  const lines = path ? readLedger(path) : [];
  const since = new Date(now - 30 * 24 * 3600_000);
  const [images, clips] = await Promise.all([
    db.job.findMany({ where: { kind: "generation", status: "succeeded", provider: { startsWith: "modal:" }, costActual: { gt: 0 }, finishedAt: { gte: since }, node: { type: { in: ["shot_keyframe", "character_sheet", "location_ref"] } } }, select: { costActual: true }, take: 500, orderBy: { finishedAt: "desc" } }),
    db.job.findMany({ where: { kind: "generation", status: "succeeded", provider: { startsWith: "modal:" }, costActual: { gt: 0 }, finishedAt: { gte: since }, node: { type: "shot_video" } }, select: { costActual: true, projectId: true, finishedAt: true }, take: 500, orderBy: { finishedAt: "desc" } }),
  ]);
  const rates = computeRates(lines, {
    images: images.map((x) => Number(x.costActual)),
    clips: clips.map((x) => ({ projectId: x.projectId, usd: Number(x.costActual), finishedAt: x.finishedAt! })),
  });
  cache = { at: now, ledgerSize: size, rates };
  return rates;
}
