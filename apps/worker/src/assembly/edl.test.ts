import { describe, expect, it } from "vitest";
import { bestWindow, buildEdl, cutFrameIndices, driftFrames, entryFrames, formatEdl, frameMotion, MOTION_BAND, scoreWindow, shotLengths, SSIM_FLOOR, type ClipMeasure } from "./edl";

/** A Wan-like clip measure: 81 frames at 16 fps, SSIM falling linearly from `s0` to `s1`, motion `m` per step. */
const clip = (o: { s0?: number; s1?: number; m?: number | ((i: number) => number); n?: number; fps?: number } = {}): ClipMeasure => {
  const n = o.n ?? 81, s0 = o.s0 ?? 0.98, s1 = o.s1 ?? 0.5;
  const m = typeof o.m === "function" ? o.m : () => (o.m as number | undefined) ?? 1;
  return { fps: o.fps ?? 16, ssim: Array.from({ length: n }, (_, i) => s0 + ((s1 - s0) * i) / (n - 1)), motion: Array.from({ length: n }, (_, i) => (i === 0 ? 0 : m(i))) };
};

describe("editor pass: motion", () => {
  it("frameMotion is the mean absolute luma step in % of full scale", () => {
    const a = new Uint8Array([0, 0, 0, 0]), b = new Uint8Array([255, 255, 0, 0]);
    expect(frameMotion([a, b, b])).toEqual([0, 50, 0]);
  });
  it("drift frames: none unless the clip check flagged the clip, then from the first frame below the threshold", () => {
    expect(driftFrames([0.9, 0.3, 0.5], false, 0.4)).toEqual([false, false, false]);
    expect(driftFrames([0.9, 0.5, 0.35, 0.45], true, 0.4)).toEqual([false, false, true, true]);
  });
});

describe("editor pass: the best window (§2, revised)", () => {
  it("skips a frozen start: the window moves past frames that do not move", () => {
    const m = clip({ s0: 0.95, s1: 0.9, m: (i) => (i <= 6 ? 0.02 : 1) }); // frozen first 6 steps
    const w = bestWindow(m, 4);
    expect(w.start).toBe(6);
    expect(w.inBand).toBe(1);
    expect(w.reason).toMatch(/^window 0\.38-4\.38 s, score 0\.\d\d \(min SSIM 0\.9\d, motion 1\.0%, 100% of steps in band\)$/);
  });
  it("prefers the window that stays closest to the keyframe when motion is equal (earliest on a tie)", () => {
    expect(bestWindow(clip(), 4).start).toBe(0);
    expect(bestWindow(clip({ s0: 0.8, s1: 0.8 }), 4).start).toBe(0);
  });
  it("a window with a frame under the SSIM floor or a drift-flagged frame scores 0", () => {
    const m = clip({ s0: 0.9, s1: 0.2 });
    expect(scoreWindow(m, 40, 40).score).toBe(0);
    expect(scoreWindow(m, 40, 40).broken).toMatch(`< ${SSIM_FLOOR}`);
    const d = { ...clip(), drift: Array.from({ length: 81 }, (_, i) => i >= 60) };
    expect(scoreWindow(d, 20, 41).broken).toBe("frame 60 flagged as drift");
    expect(bestWindow(d, 3).outSec).toBeLessThanOrEqual(60 / 16);
  });
  it("too much motion (a jump) counts as out of band", () => {
    const m = clip({ s0: 0.8, s1: 0.8, m: (i) => (i === 10 ? MOTION_BAND[1] + 1 : 1) });
    expect(scoreWindow(m, 0, 64).inBand).toBeLessThan(1);
    expect(bestWindow(m, 4).start).toBe(10); // starts on the jump frame: the step INTO it is outside the window
  });
  it("when no window passes, keeps the clip's start and says why", () => {
    const w = bestWindow(clip({ s0: 0.3, s1: 0.2 }), 4);
    expect([w.start, w.score]).toEqual([0, 0]);
    expect(w.reason).toMatch(/no window passes \(frame 0 SSIM 0\.3 < 0\.35\), kept the clip's start/);
  });
});

describe("editor pass: shot lengths (§2-§3)", () => {
  it("caps build shots at 4 s (1 s handle) and gives the payoff what is left, so the total matches the plan", () => {
    const L = shotLengths([{ id: "a", plannedSec: 4, clipSec: 5.0625 }, { id: "b", plannedSec: 4, clipSec: 5.0625 }, { id: "c", plannedSec: 5, clipSec: 5.0625, payoff: true }]);
    expect(L.frames).toEqual([96, 96, 120]);
    expect(L.filmSec).toBe(13);
    expect(L.shortSec).toBe(0);
  });
  it("a 5 s planned build shot is cut to 4 s and the shortfall goes to the payoff (up to its clip)", () => {
    const L = shotLengths([{ id: "a", plannedSec: 5, clipSec: 5.0625 }, { id: "b", plannedSec: 3, clipSec: 5.0625, payoff: true }]);
    expect(L.frames).toEqual([96, 96]); // payoff 3 + 1 s shortfall = 4 s
    expect(Math.abs(L.filmSec - L.plannedSec)).toBeLessThanOrEqual(0.5);
  });
  it("reports the shortfall when the clips cannot reach the plan (3 Wan clips for 15 s)", () => {
    const L = shotLengths([5, 5, 5].map((p, i) => ({ id: `s${i}`, plannedSec: p, clipSec: 5.0625 })));
    expect(L.heroIndex).toBe(2); // no payoff marked: the last shot
    expect(L.filmSec).toBe(13);
    expect(L.shortSec).toBe(2);
  });
  it("a dissolve overlaps 0.5 s; the payoff takes it back so the total stays on the plan", () => {
    const L = shotLengths([{ id: "a", plannedSec: 3, clipSec: 5.0625 }, { id: "b", plannedSec: 4, clipSec: 5.0625, timePasses: true, payoff: true }]);
    expect(L.dissolveFrames).toEqual([0, 12]);
    expect(L.frames).toEqual([72, 108]);
    expect(L.filmSec).toBe(7);
  });
});

describe("editor pass: the EDL", () => {
  const shots = [
    { id: "s1", plannedSec: 4, measure: clip() },
    { id: "s2", plannedSec: 3, measure: clip({ m: (i) => (i < 8 ? 0 : 1) }), timePasses: true },
    { id: "s3", plannedSec: 5, measure: clip(), payoff: true },
  ].map((s) => ({ ...s, clipSec: 81 / 16 }));
  const edl = buildEdl(shots);

  it("fades in on the first shot, dissolves only where time passes, hard cuts elsewhere; fades out 0.8 s", () => {
    expect(edl.entries.map((e) => [e.shotId, e.cutIn, e.cutInSec])).toEqual([["s1", "fade_in", 0.5], ["s2", "dissolve", 0.5], ["s3", "hard", undefined]]);
    expect(edl.fadeOutSec).toBe(0.8);
    expect(edl.look).toMatchObject({ heroShotId: "s3", grade: "a7-v2", grain: 0 });
  });
  it("in/out points are inside the clip, the trimmed frozen start shows in the reason, and the film is on the plan", () => {
    const s2 = edl.entries[1]!;
    expect(s2.inSec).toBeCloseTo(7 / 16, 4);
    expect(s2.outSec - s2.inSec).toBeCloseTo(3, 4);
    expect(s2.reason).toMatch(/window 0\.44-3\.44 s, score/);
    expect(s2.reason).toMatch(/time passes: dissolve/);
    expect(edl.entries[2]!.reason).toMatch(/hero shot/);
    for (const e of edl.entries) expect(e.outSec).toBeLessThanOrEqual(81 / 16);
    expect(Math.abs(entryFrames(edl).total / 24 - edl.plannedSec!)).toBeLessThanOrEqual(0.5);
    expect(entryFrames(edl).total).toBe(Math.round(edl.filmSec! * 24));
  });
  it("is deterministic: the same measures give the same EDL", () => {
    expect(buildEdl(shots)).toEqual(edl);
  });
  it("cut frames: the last frame before each cut and the first after (outside a dissolve's overlap)", () => {
    // s1 96 frames, s2 (72 frames) dissolves in over 12: it starts at film frame 84, is fully in at 96; s3 starts at 156
    expect(cutFrameIndices(edl)).toEqual([{ from: "s1", to: "s2", last: 83, first: 96 }, { from: "s2", to: "s3", last: 155, first: 156 }]);
  });
  it("prints one line per cut plus the look", () => {
    const t = formatEdl(edl).split("\n");
    expect(t).toHaveLength(4);
    expect(t[0]).toMatch(/^1\. s1 {2}in 0\.000 s {2}out 4\.000 s {2}\(4\.000 s\) {2}fade_in 0\.50 s {2}\| window/);
    expect(t[3]).toMatch(/fade out 0\.80 s · hero s3 · grade a7-v2 · grain 0/);
  });
});
