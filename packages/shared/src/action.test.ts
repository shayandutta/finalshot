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

import { contactOf, hitIn } from "./action";

describe("hit treatment only on a real hit (Shayan 2026-11-25)", () => {
  it("speed alone is not a hit", () => {
    for (const a of ["She runs across the rooftop", "He skateboards fast down the hill", "A car speeds past", "She sprints and leaps over the gap",
      "The camera zooms past the crowd", "She walks through the birch forest", "He throws the ball to his friend", "The wind blasts her hair"]) expect(hitIn(a), a).toBeUndefined();
  });
  it("named hits are", () => {
    expect(hitIn("He punches the attacker in the jaw")?.hit).toBe("punch");
    expect(hitIn("She kicks the door open")?.hit).toBe("kick");
    expect(hitIn("The linebacker tackles him")?.hit).toBe("body");
    expect(hitIn("Their swords clash in the rain")?.hit).toBe("weapon");
    expect(hitIn("He lands hard on the wet roof")?.hit).toBe("landing");
    expect(hitIn("The truck crashes into the wall")?.hit).toBe("crash");
    expect(hitIn("The car explodes behind her")?.hit).toBe("explosion");
  });
  it("the plan's contact wins; no plan and no hit words = no contact", () => {
    expect(contactOf({ contact: { what: "x", hit: "prop" }, action: "he punches" })).toEqual({ what: "x", hit: "prop" });
    expect(contactOf({ action: "she punches the bag" })).toEqual({ what: "punches", hit: "punch" });
    expect(contactOf({ action: "she runs fast" })).toBeUndefined();
    expect(contactOf(undefined, "he kicks the bag")?.hit).toBe("kick");
  });
});
