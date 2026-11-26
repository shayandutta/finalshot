import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { ACTION_TUNING, contactOf, findContact, type ContactMoment, type ContactPlan } from "@frameloop/shared";
import { blur, greyFrames } from "../media/motion";

const run = promisify(execFile);

/**
 * Item 1 (docs/ACTION_MOTION_PLAN.md): the MOTION JUDGE. $0 (ffmpeg decode + CPU), per clip:
 * - energy: how much the clip moves (mean block flow, px per SECOND at 320 px wide, so 16 fps Wan and 24 fps Veo
 *   compare), against the planned intensity (calm / brisk / fast);
 * - slowMo: a fast shot that barely moves (the "floaty" Wan look; research: "chronometric hallucination");
 * - camera: a global motion fit per frame pair (translation + zoom + roll on the block flow field), classified
 *   static / pan / tilt / zoom_in / zoom_out / moving / shake, against the planned move;
 * - contact: findContact (@frameloop/shared) on the per-pair motion series: where the hit lands and how sharp it is.
 * The result rides on the clip check (ClipCheck.motionJudge), lands on the job record (clipJudgeRecord / clipTakes) and
 * breaks ties in best-of-2 (retake.ts betterTake): a dynamic take beats a floaty one when the other checks tie.
 *
 * Flow: the same block Lucas-Kanade as media/motion.ts (8 px blocks, 5x5 box blur, the same MIN_EIGEN floor and 8 px
 * cap; a test pins the per-pair mean to motion.ts pairFlow), but it keeps each block's vector so the global fit can run.
 * Single scale: it UNDER-reads big motions (whip pans, crash zooms), so "fast" readings are a floor, not a measure.
 *
 * Every threshold below is a start value: NOT MEASURED until calibrated on labelled clips (as the near-still work did).
 */

const BLOCK = 8; // = media/motion.ts BLOCK
const MIN_EIGEN = 40; // = media/motion.ts MIN_EIGEN
const MAX_PX = 8; // = media/motion.ts per-block cap

/** Energy bands, px/s at 320 px wide (mean block flow x fps). NOT MEASURED: start values. For scale: the near-still
 * floor 0.06 px/frame at 16 fps = ~1 px/s; the 4a Umbrella birch clip 0.52 px/frame = ~8 px/s. */
export const MOTION_ENERGY_PX_S = { calm: 0.8, brisk: 3, fast: 7 } as const; // NOT MEASURED
/** A fast shot below this share of the fast band is slow-motion / floaty. NOT MEASURED. */
export const SLOW_MO_SHARE = 0.5; // NOT MEASURED: fast shot under 0.5 x 7 = 3.5 px/s -> slowMo
/** Camera: global motion below this (px/s at the frame edge) counts as a static camera. NOT MEASURED. */
export const CAMERA_STATIC_PX_S = 1.5; // NOT MEASURED
/** Camera: zoom wins over pan when its edge speed is at least this share of the pan speed. NOT MEASURED. */
export const ZOOM_OVER_PAN = 0.8; // NOT MEASURED
/** Camera: per-pair translations that cancel out (|mean| < this share of mean |t|) read as shake, not a pan. NOT MEASURED. */
export const SHAKE_CONSISTENCY = 0.35; // NOT MEASURED
/** Contact: motion below this (px/s) is noise, not a hit (the series is floored here before findContact). NOT MEASURED. */
export const CONTACT_NOISE_PX_S = 0.8; // NOT MEASURED: = the calm band floor
/** Camera refit: inlier cut floor, px/frame at 320 px. NOT MEASURED. */
const INLIER_PX = 0.25; // NOT MEASURED
/** Best-of: motion scores closer than this are a tie (the first take is kept). NOT MEASURED. */
export const MOTION_SCORE_TIE = 0.05; // NOT MEASURED

export type Intensity = "calm" | "brisk" | "fast";
export type CameraClass = "static" | "pan_left" | "pan_right" | "tilt_up" | "tilt_down" | "zoom_in" | "zoom_out" | "moving" | "shake";

/** One frame pair's global motion (camera), image px at 320 wide, per frame. */
export interface PairMotion {
  mean: number; // mean block flow magnitude (flat blocks = 0), as media/motion.ts pairFlow
  tx: number; // scene translation x (+ = content moves right = the camera pans LEFT)
  ty: number; // scene translation y (+ = content moves down = the camera tilts UP)
  zoom: number; // scale rate per frame (+ = content expands = push in / zoom in)
  roll: number; // rotation rate, radians per frame
  residual: number; // mean |flow - fitted camera| over textured blocks: the subject's own motion
}

/** What the judge needs from the plan (a shot_video node's params; v2 plans carry the resolved spec). */
export interface MotionJudgePlan {
  shotId?: string;
  motion?: string; // "ambient" = a living still: not judged
  cameraMove?: string;
  /** Leftovers L1 (gap #6): the shot's action text (a shot_video node carries it as motionPrompt = the plan shot's action) */
  action?: string;
  motionPrompt?: string;
  spec?: { move?: string; intensity?: Intensity; contact?: ContactPlan; beat?: string; action?: string };
}

/** The shot's action words: the node's own action line, else its motion prompt (the plan shot's action). */
export const shotActionOf = (p: { action?: string; motionPrompt?: string }): string | undefined => p.action ?? p.motionPrompt;
/** The shot's contact: planned (spec.contact) or named hit words in its action text (contactOf); never speed alone. */
export const contactOfPlan = (p: MotionJudgePlan): ContactPlan | undefined => contactOf(p.spec, shotActionOf(p));

export interface MotionJudgeResult {
  version: typeof MOTION_JUDGE_VERSION;
  fps: number;
  pairs: number;
  /** mean block flow, px/s at 320 px wide; subject = after removing the camera fit */
  energy: number;
  subjectEnergy: number;
  intensity: Intensity; // the planned one (default calm)
  band: "still" | Intensity; // the band the measured energy reaches
  /** energy / the planned band's floor, capped at 2 */
  energyRatio: number;
  slowMo: boolean;
  camera: { planned: string; measured: CameraClass; panPxS: number; zoomPxS: number; fits: boolean | null; reason: string };
  /** action shots only (a planned contact, or intensity fast) */
  contact?: ContactMoment;
  /** 0-1: higher = more dynamic and on-plan (best-of tie-break); see motionScore */
  score: number;
  /** problems worth a look (slow motion, the wrong camera move, a weak hit); never fails a clip on its own */
  notes: string[];
}

/** Bump when the method or a threshold changes (stored with every result). */
export const MOTION_JUDGE_VERSION = "motion-judge-v1";

/** Pure: the block LK flow field between two blurred frames and its global (camera) fit. */
export function pairMotion(a: Float32Array, b: Float32Array, w: number, h: number): PairMotion {
  const xs: number[] = [], ys: number[] = [], us: number[] = [], vs: number[] = [];
  let total = 0, blocks = 0;
  for (let by = 1; by + BLOCK < h - 1; by += BLOCK) {
    for (let bx = 1; bx + BLOCK < w - 1; bx += BLOCK) {
      let sxx = 0, syy = 0, sxy = 0, sxt = 0, syt = 0;
      for (let y = by; y < by + BLOCK; y++) {
        for (let x = bx; x < bx + BLOCK; x++) {
          const i = y * w + x;
          const ix = (a[i + 1]! - a[i - 1]! + b[i + 1]! - b[i - 1]!) / 4;
          const iy = (a[i + w]! - a[i - w]! + b[i + w]! - b[i - w]!) / 4;
          const it = b[i]! - a[i]!;
          sxx += ix * ix; syy += iy * iy; sxy += ix * iy; sxt += ix * it; syt += iy * it;
        }
      }
      blocks++;
      const tr = sxx + syy, det = sxx * syy - sxy * sxy;
      const minEig = tr / 2 - Math.sqrt(Math.max(0, (tr * tr) / 4 - det));
      if (minEig < MIN_EIGEN || det <= 1e-6) continue;
      let u = (-syy * sxt + sxy * syt) / det;
      let v = (sxy * sxt - sxx * syt) / det;
      const m = Math.hypot(u, v);
      if (m > MAX_PX) { u *= MAX_PX / m; v *= MAX_PX / m; }
      total += Math.min(MAX_PX, m);
      xs.push(bx + BLOCK / 2); ys.push(by + BLOCK / 2); us.push(u); vs.push(v);
    }
  }
  const mean = blocks ? total / blocks : 0;
  const n = us.length;
  if (n < 3) return { mean, tx: 0, ty: 0, zoom: 0, roll: 0, residual: 0 };
  // similarity fit u = tx + s*x - r*y, v = ty + s*y + r*x (the camera). Coordinates centred at the frame centre.
  // Robust to a moving subject: start from the median translation, then refit once on the inlier blocks only
  // (residual <= max(INLIER_PX, 2 x the median residual)).
  const cx = w / 2, cy = h / 2;
  const fit = (idx: number[], median: boolean) => {
    const k = idx.length;
    const med = (a: number[]) => { const s = [...a].sort((p, q) => p - q); return s[Math.floor(s.length / 2)]!; };
    let tx = median ? med(idx.map((i) => us[i]!)) : idx.reduce((s, i) => s + us[i]!, 0) / k;
    let ty = median ? med(idx.map((i) => vs[i]!)) : idx.reduce((s, i) => s + vs[i]!, 0) / k;
    // scale / rotation about the blocks' own centroid (decoupled from the translation), then moved to the frame centre
    const mx = idx.reduce((s, i) => s + xs[i]! - cx, 0) / k, my = idx.reduce((s, i) => s + ys[i]! - cy, 0) / k;
    const mu = idx.reduce((s, i) => s + us[i]!, 0) / k, mv = idx.reduce((s, i) => s + vs[i]!, 0) / k;
    let num = 0, rot = 0, den = 0;
    for (const i of idx) {
      const x = xs[i]! - cx - mx, y = ys[i]! - cy - my, u = us[i]! - mu, v = vs[i]! - mv;
      num += x * u + y * v; rot += x * v - y * u; den += x * x + y * y;
    }
    const zoom = den ? num / den : 0, roll = den ? rot / den : 0;
    if (!median) { tx = mu - zoom * mx + roll * my; ty = mv - zoom * my - roll * mx; }
    return { tx, ty, zoom, roll };
  };
  const resid = (f: { tx: number; ty: number; zoom: number; roll: number }, i: number) => {
    const x = xs[i]! - cx, y = ys[i]! - cy;
    return Math.hypot(us[i]! - (f.tx + f.zoom * x - f.roll * y), vs[i]! - (f.ty + f.zoom * y + f.roll * x));
  };
  const all = us.map((_, i) => i);
  const first = fit(all, true);
  const r0 = all.map((i) => resid(first, i));
  const cut = Math.max(INLIER_PX, 2 * [...r0].sort((p, q) => p - q)[Math.floor(n / 2)]!);
  const inliers = all.filter((i) => r0[i]! <= cut);
  const f = inliers.length >= 3 ? fit(inliers, false) : first;
  // over ALL blocks (flat = 0), like `mean`, so subject and total energy share one unit
  const residual = all.reduce((s, i) => s + Math.min(MAX_PX, resid(f, i)), 0) / blocks;
  return { mean, ...f, residual };
}

/** Pure: per-pair motion of a clip's grey frames. */
export function motionSeries(frames: Uint8Array[], w: number, h: number): PairMotion[] {
  const out: PairMotion[] = [];
  let prev: Float32Array | null = null;
  for (const f of frames) {
    const cur = blur(f, w, h);
    if (prev) out.push(pairMotion(prev, cur, w, h));
    prev = cur;
  }
  return out;
}

/** What each planned move should look like in the global fit. null = any motion fits (tracking, orbit, drone...). */
export function expectedCamera(move: string | undefined): { accept: CameraClass[]; label: string } | null {
  const m = move ?? "static";
  switch (m) {
    case "static": return { accept: ["static"], label: "static" };
    case "push_in": case "crash_zoom_in": case "dolly_in": return { accept: ["zoom_in"], label: "zoom in" };
    case "pull_out": case "crash_zoom_out": case "dolly_out": return { accept: ["zoom_out"], label: "zoom out" };
    case "pan_left": return { accept: ["pan_left"], label: "pan left" };
    case "pan_right": return { accept: ["pan_right"], label: "pan right" };
    case "tilt_up": case "crane_up": case "pedestal": return { accept: ["tilt_up", "moving"], label: "tilt / rise up" };
    case "tilt_down": case "crane_down": return { accept: ["tilt_down", "moving"], label: "tilt / sink down" };
    case "pan": return { accept: ["pan_left", "pan_right"], label: "pan" };
    case "tilt": return { accept: ["tilt_up", "tilt_down"], label: "tilt" };
    case "whip_pan": return { accept: ["pan_left", "pan_right", "moving", "shake"], label: "whip pan" };
    case "handheld": return { accept: ["static", "shake", "moving", "pan_left", "pan_right", "tilt_up", "tilt_down"], label: "handheld" };
    default: return null; // tracking / track_* / orbit / drone / fpv / truck / helical / hyperlapse / dolly_zoom / bullet_time / head_tracking
  }
}

/** Pure: classify the clip's global motion. Rates in px/s: pan = mean translation; zoom = scale rate x half-diagonal (edge speed). */
export function classifyCamera(series: PairMotion[], fps: number, w: number, h: number): { measured: CameraClass; panPxS: number; zoomPxS: number } {
  if (!series.length) return { measured: "static", panPxS: 0, zoomPxS: 0 };
  const n = series.length;
  const mtx = series.reduce((s, p) => s + p.tx, 0) / n, mty = series.reduce((s, p) => s + p.ty, 0) / n;
  const absT = series.reduce((s, p) => s + Math.hypot(p.tx, p.ty), 0) / n;
  const halfDiag = Math.hypot(w, h) / 2;
  const zoomPxS = (series.reduce((s, p) => s + p.zoom, 0) / n) * halfDiag * fps;
  const panPxS = Math.hypot(mtx, mty) * fps;
  const r2 = (x: number) => Math.round(x * 100) / 100;
  const out = (measured: CameraClass) => ({ measured, panPxS: r2(panPxS), zoomPxS: r2(zoomPxS) });
  if (absT * fps >= CAMERA_STATIC_PX_S && panPxS < SHAKE_CONSISTENCY * absT * fps && Math.abs(zoomPxS) < CAMERA_STATIC_PX_S) return out("shake");
  if (panPxS < CAMERA_STATIC_PX_S && Math.abs(zoomPxS) < CAMERA_STATIC_PX_S) return out("static");
  if (Math.abs(zoomPxS) >= ZOOM_OVER_PAN * panPxS) return out(zoomPxS > 0 ? "zoom_in" : "zoom_out");
  // + tx = content moves right = the camera pans left; + ty = content moves down = the camera tilts up
  if (Math.abs(mtx) >= Math.abs(mty)) return out(mtx > 0 ? "pan_left" : "pan_right");
  return out(mty > 0 ? "tilt_up" : "tilt_down");
}

/** An action shot: a planned contact, or intensity fast (ACTION_MOTION_PLAN: older films re-cut as action). */
export const isActionShot = (p: MotionJudgePlan) => !!contactOfPlan(p); // never speed alone; hit words in the action text count (L1)

/**
 * Pure: 0-1, higher = more dynamic and on-plan. Half energy (the ratio to the planned band, capped at 1), a quarter
 * camera (fits 1, unknown 0.5, off 0), a quarter contact strength on action shots (else the energy share again).
 * The weights are NOT MEASURED.
 */
export function motionScore(r: Pick<MotionJudgeResult, "energyRatio" | "camera" | "contact">, action: boolean): number {
  const e = Math.min(1, r.energyRatio);
  const cam = r.camera.fits === null ? 0.5 : r.camera.fits ? 1 : 0;
  const hit = action ? (r.contact?.strength ?? 0) : e;
  return Math.round((0.5 * e + 0.25 * cam + 0.25 * hit) * 1000) / 1000;
}

/** Pure: the judge on decoded grey frames (MOTION_WIDTH wide) at `fps`. */
export function judgeMotionOfFrames(frames: Uint8Array[], w: number, h: number, fps: number, plan: MotionJudgePlan): MotionJudgeResult {
  return judgeMotionSeries(motionSeries(frames, w, h), w, h, fps, plan);
}

/** Pure: the judge on a per-pair series (tests feed synthetic series). */
export function judgeMotionSeries(series: PairMotion[], w: number, h: number, fps: number, plan: MotionJudgePlan): MotionJudgeResult {
  const n = series.length;
  const r3 = (x: number) => Math.round(x * 1000) / 1000;
  const energy = n ? (series.reduce((s, p) => s + p.mean, 0) / n) * fps : 0;
  const subjectEnergy = n ? (series.reduce((s, p) => s + p.residual, 0) / n) * fps : 0;
  const intensity: Intensity = plan.spec?.intensity ?? "calm";
  const band = energy >= MOTION_ENERGY_PX_S.fast ? "fast" : energy >= MOTION_ENERGY_PX_S.brisk ? "brisk" : energy >= MOTION_ENERGY_PX_S.calm ? "calm" : "still";
  const energyRatio = Math.min(2, energy / MOTION_ENERGY_PX_S[intensity]);
  const slowMo = intensity === "fast" && energy < SLOW_MO_SHARE * MOTION_ENERGY_PX_S.fast;
  const move = plan.spec?.move ?? plan.cameraMove ?? "static";
  const cam = classifyCamera(series, fps, w, h);
  const want = expectedCamera(move);
  const fits = want ? want.accept.includes(cam.measured) : null;
  const camera = { planned: move, ...cam, fits, reason: want ? `planned ${want.label}, measured ${cam.measured.replace("_", " ")}` : `planned ${move}: any camera motion fits (not checked)` };
  const action = isActionShot(plan);
  // the series is floored at CONTACT_NOISE_PX_S first: on a near-frozen clip the median is ~0 and any codec flicker
  // would read as a perfect hit (seen: launch/desert-sh1.mp4, 0.1 px/s, strength 1 without the floor)
  const floor = CONTACT_NOISE_PX_S / Math.max(1, fps);
  const planned = contactOfPlan(plan); // a hit named only in words has no planned point: the default plannedAt
  const contact = action ? findContact(series.map((p) => Math.max(floor, p.mean)), fps, { shotId: plan.shotId ?? "clip", ...(planned ? { plan: planned } : {}) }) : undefined;
  const notes: string[] = [];
  if (slowMo) notes.push(`slow motion: a fast shot moves ${r3(energy)} px/s (< ${SLOW_MO_SHARE * MOTION_ENERGY_PX_S.fast})`);
  else if (energyRatio < 1) notes.push(`under-energised: ${r3(energy)} px/s for a ${intensity} shot (band floor ${MOTION_ENERGY_PX_S[intensity]})`);
  if (fits === false) notes.push(`camera off-plan: ${camera.reason}`);
  if (contact && contact.source === "plan") notes.push(`no clear hit: motion peak strength ${r3(contact.strength)} < ${ACTION_TUNING.minStrength}`);
  const base = { energyRatio: r3(energyRatio), camera, ...(contact ? { contact } : {}) };
  return {
    version: MOTION_JUDGE_VERSION, fps, pairs: n, energy: r3(energy), subjectEnergy: r3(subjectEnergy), intensity, band, slowMo,
    ...base, score: motionScore(base, action), notes,
  };
}

/** The clip's frame rate (ffprobe avg_frame_rate); 16 (Wan) when it cannot be read. */
export async function clipFps(video: Buffer): Promise<number> {
  const dir = await mkdtemp(join(tmpdir(), "frameloop-fps-"));
  try {
    const input = join(dir, "in.mp4");
    await writeFile(input, video);
    const { stdout } = await run("ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=avg_frame_rate", "-of", "csv=p=0", input]);
    const [a, b] = stdout.trim().split("/").map(Number);
    const fps = b ? a! / b : a!;
    return Number.isFinite(fps) && fps > 0 ? Math.round(fps * 1000) / 1000 : 16;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/**
 * A finished clip's motion judgement ($0: ffmpeg + CPU). Null for a living still (motion "ambient"): it is not
 * meant to move. ~1-2 s per 5 s clip (one decode + per-block LK): NOT MEASURED on a loaded machine.
 */
export async function judgeClipMotion(video: Buffer, plan: MotionJudgePlan): Promise<MotionJudgeResult | null> {
  if (plan.motion === "ambient") return null;
  const [{ frames, width, height }, fps] = await Promise.all([greyFrames(video), clipFps(video)]);
  return judgeMotionOfFrames(frames, width, height, fps, plan);
}
