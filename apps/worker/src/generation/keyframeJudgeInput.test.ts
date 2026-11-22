import { describe, expect, it } from "vitest";
import { isSoftProblem, keyframeJudgeInput } from "./keyframeGate";

/** Pure (no DB, no LLM): what each keyframe's judge call is asked (Phase 3 review 2026-11-22). */
const img = Buffer.from("png");
const maeve = { params: { description: "Maeve: red hair, cream sweater", kind: "person" }, image: img };

describe("keyframeJudgeInput", () => {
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
  it("a planned-shot mismatch is a soft problem; a wrong people count is hard", () => {
    expect(isSoftProblem("onePlace doesn't match the plan: ice slab")).toBe(true);
    expect(isSoftProblem("gaze doesn't match the plan: stares into the lens")).toBe(true);
    expect(isSoftProblem("2 people in frame, 1 planned")).toBe(false);
  });
});
