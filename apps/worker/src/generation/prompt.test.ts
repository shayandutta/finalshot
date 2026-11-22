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

const kf = (params: Record<string, unknown>) => ({ type: "shot_keyframe", params: { camera: "medium", people: 1, ...params }, seed: 1 });

describe("keyframe prompt: A3 notes (gaze, props keep their state)", () => {
  it("nobody looks into the camera unless the shot asks for it", () => {
    expect(buildPrompt(kf({ firstFrame: "Medium shot. He tears the paratha with both hands" }), [])).toMatch(/never into the lens|Nobody looks into the camera/); // medium: the eye-line rule (2026-11-22)
    expect(buildPrompt(kf({ firstFrame: "Close-up. She looks straight into the camera" }), [])).not.toMatch(/never into the lens|Nobody looks into the camera/);
    expect(buildPrompt(kf({ people: 0, firstFrame: "The empty kitchen" }), [])).not.toMatch(/Nobody looks into the camera/);
  });
  it("carries the earlier state of the scene into every later shot at the place", () => {
    const p = buildPrompt(kf({ firstFrame: "Close-up. He wipes his fingers" }), [], { priorState: "The paratha is half eaten on the plate." });
    expect(p).toMatch(/Earlier in this scene: The paratha is half eaten on the plate\. Every object keeps the state it has by now/);
    expect(buildPrompt(kf({ firstFrame: "Close-up. He wipes his fingers" }), [])).not.toMatch(/Earlier in this scene/);
  });
});

/** Supervisor review P1.6 / P1.7: the scene's light word for word in BOTH prompts; a natural lens on people. */
describe("light lock and lens", () => {
  const light = "Deep indigo sky with a faint amber glow bleeding across the horizon from the rising sun, casting sharp cold light.";
  it("the location's light line reaches the keyframe and the Wan prompt verbatim", () => {
    const loc = { type: "location_ref", params: { description: "Ridge: frost-covered rock", light, interior: false }, seed: 1 };
    const keyframe = buildPrompt({ type: "shot_keyframe", params: { camera: "medium", people: 1, firstFrame: "Medium shot. She climbs up the rock." }, seed: 1 }, [loc as never]);
    const video = buildPrompt({ type: "shot_video", params: { motionPrompt: "She climbs up the rock towards the summit.", light, camera: "medium" }, seed: 1 }, []);
    expect(keyframe).toContain(light);
    expect(video).toContain(light);
  });
  it("medium and close shots ask for a natural 50-85 mm look in both prompts", () => {
    for (const camera of ["medium", "close"] as const) {
      const keyframe = buildPrompt({ type: "shot_keyframe", params: { camera, people: 1, firstFrame: "x" }, seed: 1 }, []);
      const video = buildPrompt({ type: "shot_video", params: { motionPrompt: "x", camera }, seed: 1 }, []);
      for (const p of [keyframe, video]) expect(p).toMatch(/(50|85)mm .*natural (perspective and natural )?facial proportions/);
    }
  });
});

describe("place images: the described ground right up to the camera (Ridge at Dawn's paved foreground)", () => {
  it("the plate prompt names its terrain for the foreground", () => {
    const p = buildPrompt({ type: "location_ref", params: { description: "Ridge: a steep, frost-covered rocky ridge", interior: false }, seed: 1 }, []);
    expect(p).toMatch(/The ground right up to the camera is the terrain described: Ridge: a steep, frost-covered rocky ridge/);
  });
});

describe("animal references (Desert Sunset item 2): a natural pose, one animal standing in full side profile", () => {
  const sheet = (params: Record<string, unknown>) => buildPrompt({ type: "character_sheet", params, seed: 1 }, []);
  it("an animal is photographed standing, in full side profile, whole, alone: never a front/side/back set", () => {
    const p = sheet({ kind: "animal", description: "Beast: a grey beast" });
    expect(p).toMatch(/one animal standing naturally on all its legs, in full side profile/);
    expect(p).toMatch(/The whole animal is visible from head to tail and down to its feet/);
    expect(p).toMatch(/Exactly one animal with one head and one body, shown once, the only thing in the frame/);
    expect(p).toMatch(/Plain light-grey studio backdrop/);
    expect(p).not.toMatch(/facing the camera|seen from behind|person/);
  });
  it("an animal sheet stays the side profile even if a view is set; people keep front/side/back", () => {
    expect(sheet({ kind: "animal", description: "Beast: a grey beast", view: "back" })).toMatch(/in full side profile/);
    expect(sheet({ kind: "person", description: "Mara: a hiker" })).toMatch(/one person standing alone, facing the camera/);
    expect(sheet({ kind: "person", description: "Mara: a hiker", view: "side" })).toMatch(/in profile, facing left/);
    expect(sheet({ kind: "person", description: "Mara: a hiker", view: "back" })).toMatch(/seen from behind/);
    expect(sheet({ kind: "vehicle", description: "Van: a blue van" })).toMatch(/Photograph of one vehicle, whole and centred/);
  });
});
