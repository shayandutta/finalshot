import type { ShotList } from "./shotList";
import { worldsOf } from "./transitionFilm";
import { filmTimeline } from "./filmTimeline";
import { renderRouteFor } from "./workflows/render";
import { PERFORMANCE_LIMITS, WORLD_EDIT_LIMITS, type PerformanceClip, type WorldEditParam } from "./videoEditSchema";

/**
 * Gap #19 (video-to-video world edit) and gap #20 (performance transfer): which shots take which route. Pure; code,
 * never the LLM. Research + sources: docs/research/VIDEO_EDIT_AND_PERFORMANCE.md (fal pages read 2026-11-26).
 *
 * #19 WORLD_EDIT=1 (off by default): an M1 "Room to anywhere" film (a transition plan whose opening is the user's real
 * video and whose voice track is that video's own audio) makes each world-B shot by EDITING the real video's segment
 * under it (the person, motion and mouth stay real; the place becomes world B) on Kling O1 Edit. The segment is the
 * shot's span on the film's timeline as the editor cuts it (filmTimeline: cold open, bridges, cross-transitions and the
 * hero's overlap make-up; Leftovers L2) + the voice track offset, so the real mouth stays on the voice laid under it. A shot outside the model's 3-10.05 s window gets no param (planned generated route).
 *
 * #20 PERFORMANCE_TRANSFER=1 (off by default): a shot with the user's own performance clip (spec.performance, set by the
 * card) is made by driving its approved keyframe with that clip on Kling 3 Motion Control.
 *
 * Either route falls back to the generated route on any problem (recorded on the job): never a failed film.
 */

/** fal-ai/kling-video/o1/video-to-video/edit: "$0.168 per seconds" (llms.txt, 2026-11-26) */
export const WORLD_EDIT_MODEL = "fal-ai/kling-video/o1/video-to-video/edit";
export const WORLD_EDIT_USD_PER_SEC = 0.168;
/** fal-ai/kling-video/v3/standard/motion-control: "$0.126 per seconds" (llms.txt, 2026-11-26) */
export const PERFORMANCE_MODEL = "fal-ai/kling-video/v3/standard/motion-control";
export const PERFORMANCE_USD_PER_SEC = 0.126;

export const worldEditOn = (env: Record<string, string | undefined> = process.env) => env.WORLD_EDIT === "1";
export const performanceTransferOn = (env: Record<string, string | undefined> = process.env) => env.PERFORMANCE_TRANSFER === "1";

/**
 * Leftovers L2: GET /quickstart/performance-options, for the card's "Use my performance": available only with
 * PERFORMANCE_TRANSFER=1 and a fal key (mock mode: the card works, the worker records "no provider" and makes the
 * generated clip). Never the key. Pure.
 */
export function performanceOptions(env: Record<string, string | undefined> = process.env): { available: boolean; reason?: string; usdPerSec: number; minSec: number; maxSec: number } {
  const reason = !performanceTransferOn(env) ? "off on this server (PERFORMANCE_TRANSFER is not 1)" : env.PROVIDER_MODE !== "mock" && !env.FAL_KEY ? "needs FAL_KEY" : undefined;
  return { available: !reason, ...(reason ? { reason } : {}), usdPerSec: PERFORMANCE_USD_PER_SEC, minSec: PERFORMANCE_LIMITS.minSec, maxSec: PERFORMANCE_LIMITS.maxSec };
}

const round3 = (n: number) => Math.round(n * 1000) / 1000;
const round4 = (n: number) => Math.round(n * 10_000) / 10_000;

export const worldEditUsd = (sec: number) => round4(Math.max(0, sec) * WORLD_EDIT_USD_PER_SEC);
export const performanceUsd = (sec: number) => round4(Math.max(0, sec) * PERFORMANCE_USD_PER_SEC);

type PlanLike = Pick<ShotList, "shots" | "locations"> & Partial<Pick<ShotList, "voiceTrack" | "placePack" | "coldOpen" | "style" | "beats" | "adLook" | "workflow">>;

/** The real video an M1 film opens with (the world-A shot cut from it), or undefined. */
export function realSourceOf(list: Pick<ShotList, "shots">): { assetId: string; assetKey: string } | undefined {
  const rf = [...list.shots].sort((a, b) => a.order - b.order).find((s) => s.spec?.realFootage)?.spec?.realFootage;
  return rf ? { assetId: rf.assetId, assetKey: rf.assetKey } : undefined;
}

/** Why a shot does not take the world-edit route (undefined = it does). Pure. */
export function worldEditSkip(list: PlanLike, shotId: string): string | undefined {
  const w = worldsOf(list);
  if (!w) return "not a transition film";
  if (list.voiceTrack?.source !== "world_a") return "the film's voice is not the real video's own audio (not M1)";
  const src = realSourceOf(list);
  if (!src || src.assetId !== list.voiceTrack.assetId) return "no real opening cut from the voice track's video";
  const shot = list.shots.find((s) => s.id === shotId);
  if (!shot) return "no such shot";
  if (shot.spec?.realFootage) return "already real footage";
  if (!w.b.some((s) => s.id === shotId)) return "not a world-B shot";
  if (shot.durationSec < WORLD_EDIT_LIMITS.minSec || shot.durationSec > WORLD_EDIT_LIMITS.maxSec) return `${shot.durationSec} s is outside the edit model's ${WORLD_EDIT_LIMITS.minSec}-${WORLD_EDIT_LIMITS.maxSec} s`;
  return undefined;
}

/**
 * The world-edit param for a shot, or undefined (the node then has no `worldEdit` key: params and hash unchanged).
 * Only with `on` (WORLD_EDIT=1). The segment may run past the end of the real video: the worker then falls back.
 * `env` says whether bridges are made (renderRouteFor): they add their seconds to the timeline before the next shot.
 */
export function worldEditFor(list: PlanLike, shotId: string, on: boolean, env: Record<string, string | undefined> = {}): WorldEditParam | undefined {
  if (!on || worldEditSkip(list, shotId)) return undefined;
  const src = realSourceOf(list)!;
  const shot = list.shots.find((s) => s.id === shotId)!;
  const span = filmTimeline(list, { bridges: !!renderRouteFor(list, env).bridges }).find((s) => s.id === shotId)!;
  const inSec = round3(span.startSec + (list.voiceTrack?.offsetSec ?? 0));
  const loc = list.locations.find((l) => l.id === shot.locationId);
  const place = loc ? `${loc.name}: ${loc.description}` : list.placePack?.name ?? "the planned place";
  return { assetId: src.assetId, assetKey: src.assetKey, inSec, outSec: round3(inSec + shot.durationSec), place: place.slice(0, 800) };
}

/**
 * The performance clip a shot sends, clamped to the shot's length and the model's 10 s, or undefined. Only with `on`
 * (PERFORMANCE_TRANSFER=1), never on real footage or a world-edit shot (the real person is already there).
 */
export function performanceFor(list: Pick<ShotList, "shots">, shotId: string, on: boolean, worldEdit = false): PerformanceClip | undefined {
  if (!on || worldEdit) return undefined;
  const shot = list.shots.find((s) => s.id === shotId);
  const p = shot?.spec?.performance;
  if (!shot || !p || shot.spec?.realFootage) return undefined;
  const outSec = Math.min(p.outSec, p.inSec + shot.durationSec, p.inSec + PERFORMANCE_LIMITS.maxSec);
  if (outSec - p.inSec < PERFORMANCE_LIMITS.minSec) return undefined;
  return { ...p, outSec: round3(outSec) };
}

/**
 * The shot_video params of both routes for one shot (the API's videoParams spreads this): {} when off or not eligible, so
 * the node's params and hash stay unchanged. A world-edit shot never also gets a performance clip.
 */
export function altRouteParams(list: PlanLike, shotId: string, env: Record<string, string | undefined> = process.env): { worldEdit?: WorldEditParam; performance?: PerformanceClip } {
  const worldEdit = worldEditFor(list, shotId, worldEditOn(env), env);
  const performance = performanceFor(list, shotId, performanceTransferOn(env), !!worldEdit);
  return { ...(worldEdit ? { worldEdit } : {}), ...(performance ? { performance } : {}) };
}

/** The alternative route's $ for a shot_video node's params (the job estimate takes the larger of this and the clip). */
export function altClipUsd(params: Record<string, unknown>): number {
  const p = params as { worldEdit?: WorldEditParam; performance?: PerformanceClip };
  if (p.worldEdit) return worldEditUsd(p.worldEdit.outSec - p.worldEdit.inSec);
  if (p.performance) return performanceUsd(p.performance.outSec - p.performance.inSec);
  return 0;
}

/**
 * The card's "Use my performance": put the user's own clip on a shot (`null` removes it). 2-10 s (the model's limit;
 * the shot grows to the clip's whole seconds, at most 10). Pure.
 */
export function setShotPerformance<T extends Pick<ShotList, "shots">>(plan: T, shotId: string, clip: PerformanceClip | null): T {
  if (!plan.shots.some((s) => s.id === shotId)) throw new Error(`no shot "${shotId}" in this plan`);
  if (clip) {
    const sec = clip.outSec - clip.inSec;
    if (!(sec > 0)) throw new Error("the clip ends before it starts");
    if (sec < PERFORMANCE_LIMITS.minSec) throw new Error(`a performance clip needs at least ${PERFORMANCE_LIMITS.minSec} s`);
    if (sec > PERFORMANCE_LIMITS.maxSec) throw new Error(`a performance clip is at most ${PERFORMANCE_LIMITS.maxSec} s (set in / out)`);
  }
  return {
    ...plan,
    shots: plan.shots.map((s) => {
      if (s.id !== shotId) return s;
      if (s.spec?.realFootage) throw new Error("this shot is your real footage already");
      const { performance: _old, ...spec } = (s.spec ?? {}) as Record<string, unknown> & { performance?: PerformanceClip };
      if (!clip) return { ...s, spec: spec as typeof s.spec };
      const need = Math.min(PERFORMANCE_LIMITS.maxSec, Math.ceil(clip.outSec - clip.inSec - 1e-9));
      return { ...s, durationSec: Math.max(s.durationSec, need), spec: { ...spec, performance: clip } as typeof s.spec };
    }),
  };
}

/** Kling O1 Edit prompt: keep the person and motion exactly, swap only the surroundings (to @Image1 when sent). */
export function worldEditPrompt(place: string, hasImage: boolean): string {
  return [
    "Keep the person in the video exactly as they are: the same face, hair, body, clothes, expression, mouth movements, gestures and timing, and the same camera framing and movement.",
    `Change only the surroundings: replace the room and everything behind and around the person with ${place.replace(/\s+/g, " ").trim().replace(/\.$/, "")}${hasImage ? ", looking like the place in @Image1 (ignore any person in @Image1)" : ""}.`,
    "Match the light on the person to the new place. Photorealistic, natural phone-camera look, no text, no added people in front of the person.",
  ].join(" ");
}

/** Kling Motion Control prompt: the keyframe's person and place, moved by the clip. */
export function performancePrompt(part: PerformanceClip["part"], action?: string): string {
  const what = part === "face" ? "the facial expressions, head movements and mouth movements" : "the body movements, gestures, facial expressions and head movements";
  return `The person in the image performs ${what} of the person in the reference video, with the same timing. Keep the person's face, hair, clothes and the place exactly as in the image.${action ? ` ${action.replace(/\s+/g, " ").trim().slice(0, 300)}` : ""}`;
}
