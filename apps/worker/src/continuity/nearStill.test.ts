import { describe, expect, it } from "vitest";
import { nearStillRule, plannedMotion } from "./nearStill";
import { takeCheckOf, type ClipCheck } from "./processor";

const m = (flowMean: number) => ({ flowMean, flowP90: flowMean * 1.3, method: "lk-block-320" as const });

describe("near-still clip check (Shayan 2026-11-23)", () => {
  it("planned motion: camera move or a physical action; ambient and static+still shots plan none", () => {
    expect(plannedMotion({ spec: { move: "push_in", action: "she waits" } })).toEqual(["camera move push_in"]);
    expect(plannedMotion({ spec: { move: "static", action: "he raises the lantern" } })[0]).toMatch(/raises/);
    expect(plannedMotion({ spec: { move: "static", action: "she sits by the window, gazing out" } })).toEqual([]);
    expect(plannedMotion({ cameraMove: "pan_left", motionPrompt: "x" })).toEqual(["camera move pan_left"]);
    expect(plannedMotion({ motion: "ambient", cameraMove: "pan_left" })).toEqual([]);
  });
  it("near-still + planned motion = FAIL; near-still without = FLAG only; moving = neither", () => {
    const fail = nearStillRule(m(0.038), { spec: { move: "push_in", action: "a" } });
    expect(fail).toMatchObject({ nearStill: true, fail: true, flag: false, threshold: 0.06 });
    expect(fail.reason).toMatch(/push_in/);
    expect(nearStillRule(m(0.038), { spec: { move: "static", action: "she waits" } })).toMatchObject({ nearStill: true, fail: false, flag: true });
    expect(nearStillRule(m(0.124), { spec: { move: "push_in", action: "a" } })).toMatchObject({ nearStill: false, fail: false, flag: false });
    expect(nearStillRule(m(0.01), { motion: "ambient" })).toMatchObject({ nearStill: false, fail: false });
  });
  it("a green clip that is near-still with a planned move fails the take (CLIP_RETAKE); a flag does not", () => {
    const base = { verdict: { score: "green", reason: "ok" }, cacheKey: "k", framesKeys: [], cached: false, judgedBy: "gemini" } as unknown as ClipCheck;
    const failed = takeCheckOf({ ...base, motion: nearStillRule(m(0.03), { spec: { move: "orbit" } }) });
    expect(failed).toMatchObject({ failed: true, score: "red", hard: 1, nearStill: "fail", flowMean: 0.03 });
    expect(failed.reason).toMatch(/near-still/);
    expect(takeCheckOf({ ...base, motion: nearStillRule(m(0.03), { spec: { move: "static", action: "she waits" } }) })).toMatchObject({ failed: false, score: "green", soft: 1, nearStill: "flag" });
    expect(takeCheckOf({ ...base, motion: null })).toMatchObject({ failed: false, hard: 0 });
  });
});
