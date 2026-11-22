import { describe, expect, it } from "vitest";
import { buildPrompt } from "./prompt";

/** Ridge at Dawn s3's plan values (2026-11-22): the keyframe prompt turns the face and names the eye line. */
const node = (params: Record<string, unknown>) => ({ id: "k", type: "shot_keyframe", params, seed: 1 }) as never;
const ridgeS3 = { people: 1, camera: "close", framingText: "close-up",
  firstFrame: "Close-up of Maya's face in three-quarter view, centred, eyes fixed on the horizon to the left as golden light catches her features.",
  action: "Maya pulls herself over the final ledge. A brilliant beam of golden sunlight reflects in her pupils, illuminating her face with warmth." };

describe("keyframe prompt: close/medium faces three-quarter or profile with a named eye line", () => {
  it("Ridge s3: three-quarter or profile, eyes on the horizon, never into the lens", () => {
    const p = buildPrompt(node(ridgeS3), []);
    expect(p).toMatch(/three-quarter view or in profile, never square to the camera; the eyes look at the horizon to the left as golden light catches her features, never into the lens/);
  });
  it("wide shots keep the plain rule; a talking-to-camera shot gets no gaze rule", () => {
    expect(buildPrompt(node({ ...ridgeS3, camera: "wide" }), [])).toMatch(/Nobody looks into the camera/);
    expect(buildPrompt(node({ ...ridgeS3, action: "She talks to camera about the cream." }), [])).not.toMatch(/never into the lens|Nobody looks into the camera/);
  });
});
