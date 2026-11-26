import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import { blur, pairFlow } from "../media/motion";
import { classifyCamera, expectedCamera, judgeClipMotion, judgeMotionSeries, MOTION_ENERGY_PX_S, motionScore, pairMotion, type PairMotion } from "./motionJudge";
import { betterTake, type TakeCheck } from "./retake";
import { takeCheckOf, type ClipCheck } from "./processor";

/** Item 1 (ACTION_MOTION_PLAN): the motion judge. $0: synthetic frames, synthetic series and ffmpeg-made clips only. */

/** A smooth textured grey frame, moved by (dx, dy) px and scaled by `s` about the centre (sub-pixel ok). */
function frame(w: number, h: number, dx = 0, dy = 0, s = 1): Uint8Array {
  const f = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const X = (x - w / 2 - dx) / s + w / 2, Y = (y - h / 2 - dy) / s + h / 2;
    f[y * w + x] = Math.round(128 + 50 * Math.sin(X / 3.1) * Math.cos(Y / 4.3) + 30 * Math.sin((X + Y) / 7.7));
  }
  return f;
}
const W = 160, H = 96;
const pm = (over: Partial<PairMotion> = {}): PairMotion => ({ mean: 0.05, tx: 0, ty: 0, zoom: 0, roll: 0, residual: 0.05, ...over });
const series = (n: number, f: (i: number) => Partial<PairMotion>) => Array.from({ length: n }, (_, i) => pm(f(i)));

describe("pairMotion: block flow + the camera fit", () => {
  it("its mean is media/motion.ts pairFlow (same LK, same floor, same cap)", () => {
    const a = blur(frame(W, H), W, H), b = blur(frame(W, H, 0.4, -0.2), W, H);
    expect(pairMotion(a, b, W, H).mean).toBeCloseTo(pairFlow(a, b, W, H), 6);
  });
  it("content moving right = +tx (the camera pans left); down = +ty; expanding = +zoom", () => {
    const a = blur(frame(W, H), W, H);
    const right = pairMotion(a, blur(frame(W, H, 0.4, 0), W, H), W, H);
    expect(right.tx).toBeGreaterThan(0.25);
    expect(Math.abs(right.ty)).toBeLessThan(0.1);
    expect(pairMotion(a, blur(frame(W, H, 0, 0.4), W, H), W, H).ty).toBeGreaterThan(0.25);
    const zin = pairMotion(a, blur(frame(W, H, 0, 0, 1.006), W, H), W, H);
    expect(zin.zoom).toBeGreaterThan(0.003);
    expect(Math.abs(zin.tx)).toBeLessThan(0.1);
    expect(pairMotion(a, blur(frame(W, H, 0, 0, 0.994), W, H), W, H).zoom).toBeLessThan(-0.003);
  });
});

describe("camera classification and the planned move", () => {
  const fps = 16;
  it("static / pan / tilt / zoom / shake from the global fit", () => {
    expect(classifyCamera(series(20, () => ({})), fps, 320, 180).measured).toBe("static");
    expect(classifyCamera(series(20, () => ({ tx: -0.5 })), fps, 320, 180).measured).toBe("pan_right");
    expect(classifyCamera(series(20, () => ({ tx: 0.5 })), fps, 320, 180).measured).toBe("pan_left");
    expect(classifyCamera(series(20, () => ({ ty: 0.5 })), fps, 320, 180).measured).toBe("tilt_up");
    expect(classifyCamera(series(20, () => ({ zoom: 0.004 })), fps, 320, 180).measured).toBe("zoom_in");
    expect(classifyCamera(series(20, () => ({ zoom: -0.004 })), fps, 320, 180).measured).toBe("zoom_out");
    expect(classifyCamera(series(20, (i) => ({ tx: i % 2 ? 0.4 : -0.4, ty: i % 3 ? 0.3 : -0.3 })), fps, 320, 180).measured).toBe("shake");
  });
  it("planned moves map to what they should look like; free moves (tracking, orbit) are not checked", () => {
    expect(expectedCamera("push_in")!.accept).toEqual(["zoom_in"]);
    expect(expectedCamera("pan_left")!.accept).toEqual(["pan_left"]);
    expect(expectedCamera(undefined)!.accept).toEqual(["static"]);
    expect(expectedCamera("orbit")).toBeNull();
    expect(expectedCamera("track_behind")).toBeNull();
  });
});

describe("the judge on a series", () => {
  const fps = 16;
  it("energy in px/s against the planned intensity; a floaty fast shot is slow motion", () => {
    const floaty = judgeMotionSeries(series(40, () => ({ mean: 0.1, residual: 0.1 })), 320, 180, fps, { spec: { intensity: "fast" } });
    expect(floaty.energy).toBeCloseTo(1.6);
    expect(floaty).toMatchObject({ band: "calm", slowMo: true, intensity: "fast" });
    expect(floaty.notes.join()).toMatch(/slow motion/);
    const brisk = judgeMotionSeries(series(40, () => ({ mean: 0.25 })), 320, 180, fps, { spec: { intensity: "brisk" } });
    expect(brisk).toMatchObject({ band: "brisk", slowMo: false, energyRatio: 1.333 });
    expect(judgeMotionSeries(series(40, () => ({ mean: 0.1 })), 320, 180, fps, { spec: { intensity: "calm" } }).slowMo).toBe(false);
  });
  it("same flow per frame at 24 fps is more energy than at 16 fps (Veo and Wan compare)", () => {
    const s = series(40, () => ({ mean: 0.3 }));
    expect(judgeMotionSeries(s, 320, 180, 24, {}).energy).toBeGreaterThan(judgeMotionSeries(s, 320, 180, 16, {}).energy);
  });
  it("camera adherence: a planned push-in that measures static is off-plan; an orbit is not checked", () => {
    const still = series(30, () => ({}));
    expect(judgeMotionSeries(still, 320, 180, fps, { spec: { move: "push_in" } }).camera).toMatchObject({ planned: "push_in", measured: "static", fits: false });
    expect(judgeMotionSeries(series(30, () => ({ zoom: 0.004 })), 320, 180, fps, { spec: { move: "push_in" } }).camera.fits).toBe(true);
    expect(judgeMotionSeries(still, 320, 180, fps, { spec: { move: "orbit" } }).camera.fits).toBeNull();
    expect(judgeMotionSeries(still, 320, 180, fps, { cameraMove: "static" }).camera.fits).toBe(true);
  });
  it("contact: action shots only (a planned contact or named hit words; never speed alone); a sharp peak near the plan's point is found", () => {
    const hit = series(80, (i) => ({ mean: i === 44 ? 2 : 0.3 }));
    const r = judgeMotionSeries(hit, 320, 180, fps, { shotId: "s4", spec: { intensity: "brisk", contact: { what: "the fist meets the pad", at: 0.55, hit: "punch", hero: true } } });
    expect(r.contact).toMatchObject({ shotId: "s4", source: "flow", strength: 1, hit: "punch", hero: true });
    expect(r.contact!.clipSec).toBeCloseTo(45 / 16);
    expect(judgeMotionSeries(hit, 320, 180, fps, { spec: { intensity: "calm" } }).contact).toBeUndefined();
    expect(judgeMotionSeries(hit, 320, 180, fps, { spec: { intensity: "fast" } }).contact).toBeUndefined(); // fast alone: no hit treatment
    expect(judgeMotionSeries(hit, 320, 180, fps, { spec: { intensity: "fast", contact: { what: "the punch lands" } } }).contact?.source).toBe("flow");
  });
  it("Leftovers L1: hit words only in the node's action text (motionPrompt / action) make it a contact shot; speed words never", () => {
    const hit = series(80, (i) => ({ mean: i === 44 ? 2 : 0.3 }));
    const r = judgeMotionSeries(hit, 320, 180, fps, { shotId: "s5", motionPrompt: "Mira punches the heavy bag", spec: { intensity: "brisk" } });
    expect(r.contact).toMatchObject({ shotId: "s5", source: "flow", hit: "punch" });
    expect(judgeMotionSeries(hit, 320, 180, fps, { action: "he tackles the runner", spec: { intensity: "fast" } }).contact?.hit).toBe("body");
    expect(judgeMotionSeries(hit, 320, 180, fps, { motionPrompt: "she sprints down the alley", spec: { intensity: "fast" } }).contact).toBeUndefined();
  });
  it("a near-frozen clip's codec flicker is not a hit (the noise floor)", () => {
    const frozen = series(80, (i) => ({ mean: i === 44 ? 0.02 : 0.001 }));
    const r = judgeMotionSeries(frozen, 320, 180, fps, { spec: { intensity: "fast", contact: { what: "the punch lands" } } });
    expect(r.contact).toMatchObject({ source: "plan", strength: 0 });
    expect(r.notes.join()).toMatch(/no clear hit/);
  });
  it("score: a dynamic on-plan take beats a floaty one", () => {
    const plan = { spec: { intensity: "fast" as const, move: "static" } };
    const dynamic = judgeMotionSeries(series(80, (i) => ({ mean: i === 44 ? 2 : 0.6 })), 320, 180, fps, plan);
    const floaty = judgeMotionSeries(series(80, () => ({ mean: 0.1 })), 320, 180, fps, plan);
    expect(dynamic.score).toBeGreaterThan(floaty.score + 0.3);
    expect(motionScore({ energyRatio: 2, camera: { fits: true } as never }, false)).toBe(1);
    expect(motionScore({ energyRatio: 0, camera: { fits: false } as never }, false)).toBe(0);
  });
});

describe("best-of-2: the motion judge breaks ties", () => {
  const take = (over: Partial<TakeCheck> = {}): TakeCheck => ({ failed: false, score: "green", hard: 0, soft: 0, reason: "ok", judgedBy: "gemini", ...over });
  const mo = (score: number, slowMo = false) => ({ score, energy: 1, slowMo, camera: "static", cameraFits: true });
  it("when the other checks tie, the dynamic take wins; slow-mo loses first", () => {
    expect(betterTake(take({ motion: mo(0.3) }), take({ motion: mo(0.8) }))).toBe(2);
    expect(betterTake(take({ motion: mo(0.8) }), take({ motion: mo(0.3) }))).toBe(1);
    expect(betterTake(take({ motion: mo(0.9, true) }), take({ motion: mo(0.5) }))).toBe(2);
  });
  it("close scores, a missing reading, or a difference in the other checks: motion does not decide", () => {
    expect(betterTake(take({ motion: mo(0.5) }), take({ motion: mo(0.53) }))).toBe(1);
    expect(betterTake(take(), take({ motion: mo(0.9) }))).toBe(1);
    expect(betterTake(take({ soft: 1, motion: mo(0.9) }), take({ motion: mo(0.1) }))).toBe(2);
    expect(betterTake(take({ score: "amber", motion: mo(0.9) }), take({ motion: mo(0.1, true) }))).toBe(2);
  });
  it("takeCheckOf carries the judge's summary (it lands in the job record's clipTakes)", () => {
    const base = { verdict: { score: "green", reason: "ok" }, cacheKey: "k", framesKeys: [], cached: false, judgedBy: "gemini", motion: null } as unknown as ClipCheck;
    const motionJudge = judgeMotionSeries(series(40, () => ({ mean: 0.1 })), 320, 180, 16, { spec: { intensity: "fast" } });
    expect(takeCheckOf({ ...base, motionJudge }).motion).toMatchObject({ score: motionJudge.score, slowMo: true, camera: "static", cameraFits: true });
    expect(takeCheckOf(base).motion).toBeUndefined();
  });
});

describe("the judge on real (ffmpeg-made) clips", () => {
  it("a scrolling texture reads as a pan right at 16 fps; a still card reads static and still; ambient is not judged", async () => {
    const dir = await mkdtemp(join(tmpdir(), "motion-judge-"));
    const ff = (args: string[]) => promisify(execFile)("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", ...args]);
    try {
      const pan = join(dir, "pan.mp4"), still = join(dir, "still.mp4");
      // a 2 s clip whose window slides right over a noise image: content moves left = the camera pans right
      await ff(["-f", "lavfi", "-i", "cellauto=s=900x400:rate=16:rule=18", "-frames:v", "1", join(dir, "tex.png")]);
      await ff(["-loop", "1", "-i", join(dir, "tex.png"), "-vf", "crop=640:360:x='t*90':y=20,format=yuv420p", "-r", "16", "-t", "2", pan]);
      await ff(["-f", "lavfi", "-i", "testsrc=size=640x360:rate=16:duration=1", "-vf", "select=eq(n\\,0),loop=15:1:0", "-pix_fmt", "yuv420p", still]);
      const p = await judgeClipMotion(await readFile(pan), { spec: { move: "pan_right", intensity: "brisk" } });
      expect(p).toMatchObject({ fps: 16, camera: { measured: "pan_right", fits: true } });
      expect(p!.energy).toBeGreaterThan(MOTION_ENERGY_PX_S.brisk);
      const s = await judgeClipMotion(await readFile(still), { spec: { move: "push_in", intensity: "fast" } });
      expect(s).toMatchObject({ band: "still", slowMo: true, camera: { measured: "static", fits: false } });
      expect(await judgeClipMotion(await readFile(still), { motion: "ambient" })).toBeNull();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }, 30_000);
});
