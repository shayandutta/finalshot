import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { applyScript, compileKeyframePrompt, compileVideoPrompt, motionPrompt, parseScript, resolveSpec, ShotListSchema } from "@frameloop/shared";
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

/** Part C (Shayan 2026-11-22): in Script mode the user's own words for each shot reach its keyframe prompt unchanged. */
describe("Script mode: the Lantern script, word for word in each keyframe prompt", () => {
  const scenes = parseScript(readFileSync(join(__dirname, "../../../../evals/judge/regressions/lantern/script.txt"), "utf8"));
  const parts = scenes.flatMap((s) => s.parts.map((p) => p.text)); // 6 shots: 4 wilderness places + 2 at the stone house
  it("6 scripted shots, each prompt carries its part verbatim (views, sizes, poses, light words)", () => {
    expect(parts).toHaveLength(6);
    for (const text of parts) {
      const p = buildPrompt(kf({ firstFrame: "Wide shot. The old woman in her red cloak.", scriptText: text }), []);
      expect(p).toContain(text.replace(/[.\s]+$/, ""));
    }
    const first = buildPrompt(kf({ firstFrame: "Wide shot, eye level, seen from behind.", scriptText: parts[0] }), []);
    for (const phrase of ["small in the frame, seen from behind", "slowly raises the lantern above her head", "The sky is a deep blue dusk", "warm flame that casts an orange glow on her cloak"]) expect(first).toContain(phrase);
    const house = buildPrompt(kf({ firstFrame: "Medium shot, side profile.", scriptText: parts[4] }), []);
    expect(house).toContain("her face in profile, lit warm by the flame with a small smile");
    expect(house).toMatch(/The script for this shot, word for word: .*\. The first instant of it: Medium shot, side profile/);
  });
  it("Idea mode (no scriptText) is unchanged", () => {
    expect(buildPrompt(kf({ firstFrame: "Medium shot. A man reads." }), [])).not.toMatch(/word for word/);
  });
});

/** Part B: a v2 plan's nodes carry the shot's resolved spec; both prompts are then compiled from it. */
describe("Shot Spec v2: prompts compiled from params.spec", () => {
  const root = join(__dirname, "../../../..");
  const plan = ShotListSchema.parse(JSON.parse(readFileSync(join(root, "evals/judge/regressions/lantern/plan-good.json"), "utf8")));
  const list = applyScript(plan, parseScript(readFileSync(join(root, "evals/judge/regressions/lantern/script.txt"), "utf8")));
  const spec = resolveSpec(list, list.shots[0]!);
  it("keyframe: the image lines from the graph + the compiled prompt; the node's firstFrame is used when FIRST INSTANT was not edited", () => {
    const sheet = { type: "character_sheet", params: { kind: "person", description: "The Woman: an old woman" }, seed: 1 };
    const p = buildPrompt({ type: "shot_keyframe", params: { camera: "wide", people: 1, action: "x", firstFrame: spec.actionStart, spec }, seed: 1 }, [sheet as never], { priorState: "The lantern is lit." });
    expect(p).toBe(compileKeyframePrompt(spec, { images: ["Image 1 is a face reference for identity only: The Woman's face and hair; their pose, clothes and place in the frame come from the description below"], priorState: "The lantern is lit.", firstFrame: spec.actionStart }));
  });
  it("an edited FIRST INSTANT (spec.actionStart differs from the node's old firstFrame) wins (Shayan 2026-11-23: edits were ignored)", () => {
    const edited = { ...spec, actionStart: "His right hand grips the umbrella handle." };
    const p = buildPrompt({ type: "shot_keyframe", params: { camera: "wide", people: 1, action: "x", firstFrame: "Old planner first frame.", spec: edited }, seed: 1 }, []);
    expect(p).toContain("His right hand grips the umbrella handle");
    expect(p).not.toContain("Old planner first frame");
  });
  it("video: compiled from the spec, with the node's motionPrompt as the action", () => {
    const p = buildPrompt({ type: "shot_video", params: { motionPrompt: "She raises the lantern.", durationSec: 4, spec }, seed: 1 }, []);
    expect(p).toBe(compileVideoPrompt(spec, { action: "She raises the lantern." }));
  });
  it("a node without spec (older plans) keeps the old prompt", () => {
    const p = buildPrompt({ type: "shot_video", params: { motionPrompt: "She raises the lantern.", durationSec: 4 }, seed: 1 }, []);
    expect(p).toBe(motionPrompt("She raises the lantern."));
  });
  it("Retake clip: the take's note ends the Wan prompt (spec and older plans)", () => {
    const v2 = buildPrompt({ type: "shot_video", params: { motionPrompt: "She raises the lantern.", durationSec: 4, spec, retakeNote: "She lifts it slowly, no head turn" }, seed: 9 }, []);
    expect(v2).toBe(`${compileVideoPrompt(spec, { action: "She raises the lantern." }).trim()} She lifts it slowly, no head turn.`);
    const old = buildPrompt({ type: "shot_video", params: { motionPrompt: "She raises the lantern.", retakeNote: "slower" }, seed: 9 }, []);
    expect(old.endsWith(" slower.")).toBe(true);
  });
});

describe("A2 (batch 2): the location plate shows the place's life", () => {
  it("a plate with life names it; a plate without life stays an empty place", () => {
    const life = { items: ["pedestrians walking past", "cars passing"], density: "busy" as const };
    const plate = buildPrompt({ type: "location_ref", params: { description: "High Street: a wet city street", interior: false, life }, seed: 1 }, []);
    expect(plate).toContain("busy open-air place outdoors");
    expect(plate).toContain("Real-world life in the background (busy, full of everyday life): pedestrians walking past, cars passing");
    const empty = buildPrompt({ type: "location_ref", params: { description: "Ridge: a rocky ridge", interior: false }, seed: 1 }, []);
    expect(empty).toContain("The place is empty of people");
  });
});

describe("F (batch 2): the plate carries the extras and the era", () => {
  it("extras + era on the location plate", () => {
    const plate = buildPrompt({ type: "location_ref", params: { description: "Bus: the lower deck", interior: true, extras: ["an old man in a flat cap"], era: "1970s" }, seed: 1 }, []);
    expect(plate).toContain("Background extras, the same people in every shot of this place");
    expect(plate).toContain("Period: 1970s");
    expect(plate).not.toContain("The place is empty of people");
  });
});
