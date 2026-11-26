import { chainDecision } from "./falRefs";
import type { ShotList } from "./shotList";

/**
 * GAPS_1126 #10: multi-shot grouping (MULTI_SHOT=1, off by default). Shayan, 2026-11-26: "only same-location,
 * continuous action; not one video with all the locations, that will be a mess".
 *
 * One fal call makes 2-3 consecutive shots of the SAME scene that continue the same action; the clip is split back into
 * per-shot clips afterwards (worker: generation/multiShotSplit.ts), so the editor, checks and takes stay per shot.
 *
 * What the models accept (docs/research/PROMPTS_KLING_SEEDANCE.md §5, read 2026-11-26):
 * - Kling 3 pro image-to-video: `multi_prompt` = [{ prompt, duration "1".."15" }] + `shot_type: "customize"` (fal
 *   OpenAPI schema); total 3-15 s (top-level `duration` enum); up to 6 shots per output (fal's Kling 3 blog). No cut
 *   times in the output (`video` only). Kling 2.6: no multi_prompt field -> never grouped.
 * - Seedance 2.0 image-to-video (and fast): no multi-shot field; "Shot 1:", "Shot 2:" labels in the ONE prompt give the
 *   model its cut points (fal's Seedance 2.0 guide); 4-15 s; no per-shot timing control (under-allocated time = the
 *   model "will compress or skip shots"); no cut times in the output (`video`, `seed`, `last_frame`). Max shots:
 *   UNVERIFIED (fal shows 3-shot examples). Seedance mini / reference-to-video: no documented multi-shot -> never grouped.
 * Our own cap is 3 shots per group (Shayan's rule), whatever the vendor allows.
 */
export function multiShotOn(env: Record<string, string | undefined>): boolean {
  return env.MULTI_SHOT === "1";
}

export type MultiShotForm = "kling multi_prompt" | "seedance shot labels";
export interface MultiShotModel { form: MultiShotForm; vendorMaxShots: number | null; minSec: number; maxSec: number; minShotSec: number }

/** Models with a documented multi-shot input on fal (sources above). Anything else is never grouped. */
export const MULTI_SHOT_MODELS: Record<string, MultiShotModel> = {
  "fal-ai/kling-video/v3/pro/image-to-video": { form: "kling multi_prompt", vendorMaxShots: 6, minSec: 3, maxSec: 15, minShotSec: 1 },
  "bytedance/seedance-2.0/image-to-video": { form: "seedance shot labels", vendorMaxShots: null, minSec: 4, maxSec: 15, minShotSec: 1 },
  "bytedance/seedance-2.0/fast/image-to-video": { form: "seedance shot labels", vendorMaxShots: null, minSec: 4, maxSec: 15, minShotSec: 1 },
};
/** Shayan's rule: 2-3 shots, never more. */
export const MULTI_SHOT_MAX_SHOTS = 3;

export function multiShotSupport(model: string | undefined): MultiShotModel | undefined {
  return model ? MULTI_SHOT_MODELS[model] : undefined;
}

export interface MultiShotGroup {
  /** stable id: the shot ids joined ("s2+s3") */
  id: string;
  shotIds: string[];
  /** the fal model that makes the whole group (every member routes there) */
  model: string;
  /** planned seconds per shot (the plan's durationSec), in order */
  durations: number[];
  totalSec: number;
}

type GShot = Pick<ShotList["shots"][number], "id" | "order" | "locationId" | "durationSec" | "continues" | "timePasses" | "camera" | "angle" | "scene" | "motion" | "spec">;

/** Why shot b may not join the group ending in a (pure). undefined = it may. */
export function joinProblem(list: { shots: GShot[] }, a: GShot, b: GShot, route: (s: GShot) => string | undefined): string | undefined {
  const d = chainDecision(list as Pick<ShotList, "shots">, b.id);
  if (!("sameSetup" in d)) return d.reason;
  if (d.prevId !== a.id) return "not the next shot";
  // the blocking scene: two script scenes in one place are two moments, never one call
  if ((a.scene ?? null) !== (b.scene ?? null)) return "another script scene";
  if (a.motion === "ambient" || b.motion === "ambient") return "a living still";
  const ra = route(a), rb = route(b);
  if (!ra || !rb) return "not on a multi-shot model";
  if (ra !== rb) return `another model route (${ra} vs ${rb})`;
  return undefined;
}

/**
 * The plan's groups (pure, deterministic: every member computes the same groups). Greedy, in plan order: a shot joins
 * the open group when joinProblem says nothing, the group has < 3 shots, and the total stays within the model's maximum.
 * `route(shot)` = the fal model this shot's clip goes to (fal:mix picks per shot), or undefined when the shot is not
 * eligible (not a fal multi-shot model, a speaking shot, reference media, a bridge, real footage ...). Groups of 1 are
 * dropped. Never across locations, scenes, routes, time jumps, light changes or non-cut transitions.
 */
export function multiShotGroups(list: { shots: GShot[] }, route: (s: GShot) => string | undefined): MultiShotGroup[] {
  const shots = [...list.shots].sort((a, b) => a.order - b.order);
  const groups: MultiShotGroup[] = [];
  let open: GShot[] = [];
  const close = () => {
    if (open.length >= 2) {
      const durations = open.map((s) => s.durationSec);
      groups.push({ id: open.map((s) => s.id).join("+"), shotIds: open.map((s) => s.id), model: route(open[0]!)!, durations, totalSec: durations.reduce((t, d) => t + d, 0) });
    }
    open = [];
  };
  for (const s of shots) {
    const m = multiShotSupport(route(s));
    if (!m || s.spec?.realFootage) { close(); continue; }
    const last = open[open.length - 1];
    const total = open.reduce((t, x) => t + x.durationSec, 0) + s.durationSec;
    if (last && open.length < MULTI_SHOT_MAX_SHOTS && total <= m.maxSec && !joinProblem({ shots }, last, s, route)) {
      open.push(s);
      continue;
    }
    close();
    open = [s];
  }
  close();
  // a group under the model's minimum length (Kling 3 s, Seedance 4 s) is not made as a group
  return groups.filter((g) => g.totalSec >= multiShotSupport(g.model)!.minSec);
}

export function groupOf(groups: MultiShotGroup[], shotId: string): { group: MultiShotGroup; index: number } | undefined {
  for (const group of groups) {
    const index = group.shotIds.indexOf(shotId);
    if (index >= 0) return { group, index };
  }
  return undefined;
}

/** Kling 3: the `multi_prompt` list (one element per shot, its own planned seconds; fal OpenAPI KlingV3MultiPromptElement). */
export function klingMultiPrompt(prompts: string[], durations: number[]): { prompt: string; duration: string }[] {
  return prompts.map((prompt, i) => ({ prompt, duration: String(Math.min(15, Math.max(1, Math.round(durations[i] ?? 1)))) }));
}

/**
 * Seedance 2.0: ONE prompt with "Shot N:" labels (fal's guide: without labels it makes one continuous take). The opening
 * line names the total length (fal's example: "15-second commercial. Shot 1: ..."), and that the shots are one place, one
 * continuous action cut on the action. The per-shot "(about N seconds)" is our addition: whether Seedance keeps it is
 * UNVERIFIED (the guide documents no timing syntax for 2.0); the split uses detected cuts anyway.
 */
export function seedanceMultiShotPrompt(prompts: string[], durations: number[]): string {
  const total = durations.reduce((t, d) => t + d, 0);
  const head = `${total}-second sequence of ${prompts.length} shots in the same place, one continuous action, a hard cut on the action between shots.`;
  const shots = prompts.map((p, i) => `Shot ${i + 1} (about ${durations[i]} seconds): ${p.trim().replace(/\s+/g, " ")}`);
  return [head, ...shots].join("\n");
}

/** Planned cut times (s from the start) between the shots, scaled to the real clip's length. */
export function plannedCuts(durations: number[], clipSec: number): number[] {
  const total = durations.reduce((t, d) => t + d, 0) || 1;
  const cuts: number[] = [];
  let at = 0;
  for (const d of durations.slice(0, -1)) {
    at += d;
    cuts.push(Math.round((at / total) * clipSec * 1000) / 1000);
  }
  return cuts;
}

/**
 * Where to cut (pure): for each planned cut, the detected scene cut nearest to it inside the window (+-max(0.75 s, 25% of
 * the shorter neighbouring shot)), else the planned time. Cuts stay in order and at least 0.5 s apart.
 */
export function chooseCuts(planned: number[], detected: number[], clipSec: number): { at: number; source: "scene cut (ffmpeg)" | "planned (no cut found)" }[] {
  const out: { at: number; source: "scene cut (ffmpeg)" | "planned (no cut found)" }[] = [];
  const bounds = [0, ...planned, clipSec];
  for (let i = 0; i < planned.length; i++) {
    const p = planned[i]!;
    const shorter = Math.min(p - bounds[i]!, bounds[i + 2]! - p);
    const window = Math.max(0.75, 0.25 * shorter);
    const prev = out.length ? out[out.length - 1]!.at : 0;
    const near = detected.filter((d) => Math.abs(d - p) <= window && d > prev + 0.5 && d < clipSec - 0.5).sort((a, b) => Math.abs(a - p) - Math.abs(b - p))[0];
    out.push(near !== undefined ? { at: near, source: "scene cut (ffmpeg)" } : { at: Math.max(p, prev + 0.5), source: "planned (no cut found)" });
  }
  return out;
}
