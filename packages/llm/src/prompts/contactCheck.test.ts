import { describe, expect, it } from "vitest";
import { CONTACT_CHECK_SYSTEM, CONTACT_CHECK_VERSION, contactCheckPrompt, parseContactCheck } from "./contactCheck";

/**
 * Action motion item 1: the "did the hit land" prompt. NOT called live. The replies below are HAND-WRITTEN fixtures in
 * the reply format the prompt asks for (no real model reply exists yet): they test the parser and the decision rule.
 */
const fixture = (over: Record<string, unknown> = {}) => ({
  frames: [{ note: "fist pulled back, pad held apart" }, { note: "fist touching the pad" }, { note: "pad pushed back, holder recoils" }],
  contactMade: { answer: "yes", reason: "frame 2: knuckles on the pad" },
  passesThrough: { answer: "no", reason: "the fist stays outside the pad" },
  reaction: { answer: "yes", reason: "the pad and holder recoil in frame 3" },
  contactFrame: 2,
  ...over,
});

describe("contact check prompt (action motion item 1)", () => {
  it("has a version", () => {
    expect(CONTACT_CHECK_VERSION).toBe("contact-v1");
  });
  it("names each frame with its time, marks the motion peak, says what should touch", () => {
    const p = contactCheckPrompt({ what: "the fist meets the pad", frameSec: [2.5, 2.75, 3], peakSec: 2.75 });
    expect(p).toContain('exactly 3 entries');
    expect(p).toContain("What should make contact: the fist meets the pad.");
    expect(p).toContain("Image 2: frame 2 at 2.75 s (the motion peak).");
    expect(p).toContain("Image 3: frame 3 at 3.00 s.");
  });
  it("stays general: describes before it answers, names the typical failures, no fixture case named", () => {
    expect(CONTACT_CHECK_SYSTEM).toMatch(/Step 1[\s\S]*Step 2/);
    expect(CONTACT_CHECK_SYSTEM).toMatch(/THROUGH/);
    expect(CONTACT_CHECK_SYSTEM).not.toMatch(/fist|pad|boxer|sword/i);
  });
});

describe("contact check reply (hand-written fixtures)", () => {
  it("touch + no pass-through + reaction = landed", () => {
    expect(parseContactCheck(fixture(), 3)).toEqual({ landed: true, reason: "frame 2: knuckles on the pad", contactFrame: 2 });
  });
  it("accepts JSON text in a ```json fence", () => {
    expect(parseContactCheck("```json\n" + JSON.stringify(fixture()) + "\n```", 3).landed).toBe(true);
  });
  it("a miss, a pass-through, no reaction and unclear are each named", () => {
    expect(parseContactCheck(fixture({ contactMade: { answer: "no", reason: "stops short" }, reaction: { answer: "none", reason: "-" }, contactFrame: null }), 3)).toMatchObject({ landed: false, problem: "missed", contactFrame: null });
    expect(parseContactCheck(fixture({ passesThrough: { answer: "yes", reason: "the fist sinks into the pad" } }), 3)).toMatchObject({ landed: false, problem: "passes_through" });
    expect(parseContactCheck(fixture({ reaction: { answer: "no", reason: "the pad does not move" } }), 3)).toMatchObject({ landed: false, problem: "no_reaction", contactFrame: 2 });
    expect(parseContactCheck(fixture({ contactMade: { answer: "unclear", reason: "motion blur" } }), 3)).toMatchObject({ landed: false, problem: "unclear" });
  });
  it("an invalid reply throws (the caller records it raw): wrong frame count, bad enum, not JSON", () => {
    expect(() => parseContactCheck(fixture(), 5)).toThrow(/3 frame notes for 5 frames/);
    expect(() => parseContactCheck(fixture({ contactMade: { answer: "maybe", reason: "" } }), 3)).toThrow();
    expect(() => parseContactCheck("the hit lands", 3)).toThrow();
  });
});
