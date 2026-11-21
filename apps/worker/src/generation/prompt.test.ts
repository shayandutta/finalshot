import { describe, expect, it } from "vitest";
import { buildPrompt } from "./prompt";

/** Camera moves kept 10/10: the user's own camera words reach BOTH prompts, verbatim. */
describe("camera words, verbatim in the keyframe and the Wan prompt", () => {
  const moves = [
    "Drone follow shot from behind and above",
    "Tracking shot alongside her",
    "a helical motion around the subject",
    "slow orbit",
    "slow push-in on her face",
  ];
  for (const text of moves) {
    it(text, () => {
      const kf = buildPrompt({ type: "shot_keyframe", params: { camera: "wide", firstFrame: "Wide shot of a red car on a coastal road.", action: "The car drives.", cameraMoveText: text }, seed: 1 }, []);
      const video = buildPrompt({ type: "shot_video", params: { motionPrompt: "The car drives along the road.", cameraMove: "drone", cameraMoveText: text }, seed: 1 }, []);
      expect(kf.toLowerCase()).toContain(text.toLowerCase());
      expect(video.toLowerCase()).toContain(text.toLowerCase());
    });
  }
});
