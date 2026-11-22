import { describe, expect, it } from "vitest";
import { isSoftProblem, keyframeJudgeInput } from "./keyframeGate";

/** Pure (no DB, no LLM): what each keyframe's judge call is asked (judge v14, Phase 3 review 2026-11-22). */
const img = Buffer.from("png");
const maeve = { params: { description: "Maeve: red hair, cream sweater", kind: "person" }, image: img };
const door = { params: { description: "Red Door: a freestanding crimson door", kind: "object" }, image: img };
const field = { params: { description: "A vast open plain of tall ripening wheat", interior: false, name: "Golden Wheat Field" }, image: img };

describe("keyframeJudgeInput", () => {
  it("counts the shot's hero objects (object/product/vehicle sheets), never the people", () => {
    const { input, planned } = keyframeJudgeInput({ image: img, params: { action: "she steps out of the red door", camera: "wide", people: 1 }, sheets: [maeve, door], location: field });
    expect(planned).toBe(1);
    expect(input.objects).toEqual(["Red Door: a freestanding crimson door"]);
    expect(input.characters).toEqual(["Maeve: red hair, cream sweater", "Red Door: a freestanding crimson door"]);
    expect(input.sheets).toHaveLength(2);
    const animal = keyframeJudgeInput({ image: img, params: { action: "a", camera: "medium", people: 0 }, sheets: [{ params: { description: "Rex: a dog", kind: "animal" } }] });
    expect(animal.input.objects).toBeUndefined();
  });
  it("asks the ground check (onePlace) on WIDE keyframes with a place, not on close or medium ones", () => {
    const ridge = { params: { description: "A steep, jagged mountain ridge covered in loose shale and cold stone.", interior: false } };
    const wide = keyframeJudgeInput({ image: img, params: { action: "dawn over the ridge", camera: "wide", people: 0 }, sheets: [], location: ridge });
    expect(wide.input.place).toBe("A steep, jagged mountain ridge covered in loose shale and cold stone.");
    expect(wide.input.gaze).toBeUndefined(); // nobody planned: no gaze
    expect(keyframeJudgeInput({ image: img, params: { action: "she climbs", camera: "medium", people: 1 }, sheets: [maeve], location: ridge }).input.place).toBeUndefined();
    expect(keyframeJudgeInput({ image: img, params: { action: "dawn", camera: "wide", people: 0 }, sheets: [] }).input.place).toBeUndefined();
  });
  it("gaze: nobody looks into the camera unless the shot asks, even for a front-angle close-up", () => {
    const close = keyframeJudgeInput({ image: img, params: { action: "Maeve stands still", firstFrame: "Close-up shot at eye level, front angle, eyes fixed on the horizon", camera: "close", people: 1 }, sheets: [maeve] });
    expect(close.input.gaze).toBe("nobody looks into the camera");
    expect(close.input.lens).toBe(true);
    expect(keyframeJudgeInput({ image: img, params: { action: "she looks straight into the camera", camera: "close", people: 1 }, sheets: [maeve] }).input.gaze).toBe("the shot asks for a look into the camera");
  });
  it("passes the previous shot (samePerson / sameLight / framing), prior state and the pinned model", () => {
    const prev = Buffer.from("prev");
    const { input } = keyframeJudgeInput({ image: img, params: { action: "a", camera: "medium", people: 1 }, sheets: [maeve], previous: prev, priorState: "the door is open", model: "gemini-3.5-flash", projectId: "p" });
    expect(input.previousShot).toBe(prev);
    expect(input.priorState).toBe("the door is open");
    expect(input.model).toBe("gemini-3.5-flash");
    expect(input.projectId).toBe("p");
  });
  it("a copied hero object is a hard problem; a missing one is soft", () => {
    expect(isSoftProblem("2 × Red Door in frame, 1 planned (x)")).toBe(false);
    expect(isSoftProblem("prop missing: Red Door (x)")).toBe(true);
    expect(isSoftProblem("onePlace doesn't match the plan: ice slab")).toBe(true);
  });
});
