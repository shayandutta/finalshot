import { describe, expect, it } from "vitest";
import { checkEyeLines } from "./shotList";

/** Ridge at Dawn s3 (2026-11-22): the plan asked for a FRONT-angle close-up, the image stared into the lens. */
const ridgeS3 = {
  id: "s3", order: 3, camera: "close", facing: "camera", characterIds: ["c1"], subjectIds: [],
  firstFrame: "Close-up of Maya's face from a front angle, positioned in the center, eyes wide and fixed on the horizon as golden light catches her features.",
  action: "Maya pulls herself over the final ledge. A brilliant beam of golden sunlight reflects in her pupils, illuminating her face with warmth.",
};
const list = (shot: object) => ({ characters: [{ id: "c1", name: "Maya" }], shots: [shot] });

describe("eye lines: people in close/medium shots face three-quarter or profile and look at something named", () => {
  it("Ridge s3 as planned (front angle, facing camera) is sent back to the planner", () => {
    const errs = checkEyeLines(list(ridgeS3) as never, "A climber reaches the summit at dawn.");
    expect(errs).toHaveLength(1);
    expect(errs[0]).toMatch(/shot s3 .*faces the camera.*three-quarter or profile.*"facing" to "side"/);
  });
  it("the same shot in three-quarter with its eye line on the horizon passes", () => {
    const fixed = { ...ridgeS3, facing: "side", firstFrame: "Close-up of Maya's face in three-quarter view, centred, eyes fixed on the horizon to the left as golden light catches her features." };
    expect(checkEyeLines(list(fixed) as never, "A climber reaches the summit at dawn.")).toEqual([]);
  });
  it("a close-up with no named target is not a repair (the keyframe prompt names a default)", () => {
    const vague = { ...ridgeS3, facing: "side", firstFrame: "Close-up of Maya's face in profile, centred.", action: "Maya breathes out slowly." };
    expect(checkEyeLines(list(vague) as never, "")).toEqual([]);
  });
  it("a talking-to-camera idea may face the lens; wide shots and shots without people are not checked", () => {
    expect(checkEyeLines(list(ridgeS3) as never, "A skincare ad: she talks to camera about the cream.")).toEqual([]);
    expect(checkEyeLines(list({ ...ridgeS3, camera: "wide" }) as never, "")).toEqual([]);
    expect(checkEyeLines(list({ ...ridgeS3, characterIds: [] }) as never, "")).toEqual([]);
  });
});
