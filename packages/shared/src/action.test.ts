import { describe, expect, it } from "vitest";
import { ACTION_TUNING, findContact, shutterFor } from "./action";

const flat = (n: number, v = 1) => Array.from({ length: n }, () => v);

describe("findContact", () => {
  it("finds a clear spike near the planned point", () => {
    const m = flat(80); m[44] = 8; // 16 fps, contact at frame 45 = 2.8125 s
    const c = findContact(m, 16, { shotId: "s1", plan: { what: "fist meets pad", at: 0.55, hit: "punch" } });
    expect(c.source).toBe("flow");
    expect(c.clipSec).toBeCloseTo(45 / 16, 5);
    expect(c.strength).toBe(1);
    expect(c.hit).toBe("punch");
  });
  it("ignores a spike far from the plan and falls back to the planned point", () => {
    const m = flat(80); m[5] = 8;
    const c = findContact(m, 16, { shotId: "s1", plan: { what: "x", at: 0.8 } });
    expect(c.source).toBe("plan");
    expect(c.clipSec).toBeCloseTo(0.8 * 81 / 16, 5);
  });
  it("a weak peak is not trusted", () => {
    const m = flat(80); m[44] = 1.3;
    expect(findContact(m, 16, { shotId: "s1" }).source).toBe("plan");
  });
  it("defaults the planned point and copes with tiny clips", () => {
    expect(findContact([1], 24, { shotId: "s", clipSec: 2 }).clipSec).toBeCloseTo(ACTION_TUNING.plannedAt * 2, 5);
  });
});

describe("shutterFor", () => {
  it("maps the report's angles", () => {
    expect(shutterFor({})).toBe(180);
    expect(shutterFor({ style: "action", beat: "impact", intensity: "fast" })).toBe(45);
    expect(shutterFor({ style: "action", beat: "attack", intensity: "brisk" })).toBe(90);
    expect(shutterFor({ style: "action", intensity: "fast" })).toBe(90);
    expect(shutterFor({ speedSmear: true })).toBe(270);
  });
});
