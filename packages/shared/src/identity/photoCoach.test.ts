import { describe, expect, it } from "vitest";
import { angleForFacing, driftCoaching, needsFromShots, photoCoach, type CoachPhoto } from "./photoCoach";
import { inputsFromDrops } from "../inputs/detect";
import { inputMode } from "../inputs/filmInputs";

const p = (angle: CoachPhoto["angle"], expression: CoachPhoto["expression"] = "neutral", o: Partial<CoachPhoto> = {}): CoachPhoto => ({ angle, expression, ...o });

describe("photoCoach (§4i): warn, don't block, except below 2 photos", () => {
  it("one photo: blocked, with the reason in plain words", () => {
    const r = photoCoach([p("front")]);
    expect(r.level).toBe("block");
    expect(r.message).toMatch(/Add at least 2 photos/);
  });
  it("a thin set: a warning with the checklist of what is missing", () => {
    const r = photoCoach([p("front"), p("front", "smiling")]);
    expect(r.level).toBe("warn");
    expect(r.message).toMatch(/Your face will look more like you with \d+ more photos?\./);
    expect(r.checklist).toEqual(expect.arrayContaining([{ label: "front", ok: true }, { label: "smiling", ok: true }, { label: "left side", ok: false }, { label: "talking", ok: false }]));
  });
  it("a full set covering what the plan needs: ok", () => {
    const r = photoCoach([p("front"), p("three_quarter_left", "smiling"), p("three_quarter_right"), p("profile_left"), p("front", "talking")]);
    expect(r.level).toBe("ok");
  });
  it("quality flags give the matching tip (face too small, sunglasses...)", () => {
    const r = photoCoach([p("front", "neutral", { faceHeightPx: 120 }), p("profile_left", "neutral", { covered: true })]);
    expect(r.tips.join(" ")).toMatch(/face fills most of the picture/);
    expect(r.tips.join(" ")).toMatch(/No sunglasses/);
  });
  it("needs come from the plan: a right profile close-up asks for the right side; no talking = no talking photo needed", () => {
    const n = needsFromShots([{ facing: "right", size: "close" }, { facing: "left", size: "wide" }]);
    expect([...n.angles]).toEqual(["front", "profile_right"]);
    const r = photoCoach([p("front"), p("front", "smiling")], n);
    expect(r.missing).toEqual(["right side"]);
  });
  it("no jargon anywhere in the copy", () => {
    const r = photoCoach([p("front")]);
    for (const s of [r.message, ...r.tips, ...r.checklist.map((c) => c.label)]) expect(s).not.toMatch(/embedding|identity score|STT|M[1-5]\b|anchor/i);
  });
});

describe("drift coaching during the run", () => {
  it("names the shot and the one photo to add", () => {
    expect(angleForFacing("left")).toBe("profile_left");
    expect(driftCoaching("Shot 4", "left", [p("front")]).message).toBe("Shot 4 needs your left side: add one photo and we'll redo it.");
    expect(driftCoaching("Shot 4", "left", [p("profile_left")]).message).toMatch(/Add another clear photo of your left side/);
  });
});

describe("step 2: the mode from what was dropped (one question at most)", () => {
  it("nothing dropped: photos + script (M5)", () => {
    const r = inputsFromDrops({ drops: [], text: "I'm in Tokyo", photos: ["a"], transition: true });
    expect("inputs" in r && inputMode(r.inputs)).toBe("M5");
  });
  it("one short video on a transition film: it is the start, no question", () => {
    const r = inputsFromDrops({ drops: [{ assetId: "v", kind: "video", durationSec: 9 }], text: "x", photos: ["a"], transition: true });
    expect("inputs" in r && r.inputs.video?.use).toBe("initial");
  });
  it("a long video, or any video on another film: ONE question, as buttons", () => {
    const r = inputsFromDrops({ drops: [{ assetId: "v", kind: "video", durationSec: 40 }], text: "x", photos: ["a"], transition: true });
    expect("ask" in r && r.ask.question).toBe("Use this video as the start, the end, or just as a reference?");
    expect("ask" in r && r.ask.options.map((o) => o.id)).toEqual(["initial", "final", "reference"]);
    const answered = inputsFromDrops({ drops: [{ assetId: "v", kind: "video", durationSec: 40 }], text: "x", photos: ["a"], transition: true, videoUse: "reference" });
    expect("inputs" in answered && answered.inputs.video?.use).toBe("reference");
  });
  it("one recording = the voice track (M4); several = one per shot (M3)", () => {
    const one = inputsFromDrops({ drops: [{ assetId: "a1", kind: "audio", durationSec: 12 }], text: "x", photos: ["a"], transition: true });
    expect("inputs" in one && inputMode(one.inputs)).toBe("M4");
    const many = inputsFromDrops({ drops: [{ assetId: "a1", kind: "audio", durationSec: 3 }, { assetId: "a2", kind: "audio", durationSec: 4 }], text: "x", photos: ["a"], transition: true });
    expect("inputs" in many && inputMode(many.inputs)).toBe("M3");
  });
});
