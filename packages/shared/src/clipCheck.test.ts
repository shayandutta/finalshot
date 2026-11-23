import { describe, expect, it } from "vitest";
import { applyClipCheck, checkClipReply, clipPlanFor, clipProblems, clipRetakeOn, colourFamilies, headClashes, judgedBy, sameSpecies, subjectName, type ClipReply } from "./clipCheck";
import type { ShotVerdict } from "./continuity";

/** Desert Sunset plan: Rider (person) + Camel (animal), 5 frames. */
const plan = clipPlanFor([{ description: "Rider: a traveler", kind: "person" }, { description: "Camel: carrying the rider", kind: "animal" }], 1, 5);

/**
 * SAVED LIVE REPLIES (not reconstructed): gemini-3.5-flash-lite, clip-v1, 2026-11-22T12:51Z,
 * out/judge-regressions/clips-2026-11-22T12-51-26-924Z.json (frames clip-sh7/sh8-f0..f100).
 */
const sh7: ClipReply = {"frames": [{"people": 1, "animals": [{"looksLike": "camel", "head": "not visible", "body": "brown", "headMatchesBody": "not visible"}], "note": "A person in a red turban and tan tunic stands with a camel in the desert."}, {"people": 1, "animals": [{"looksLike": "camel", "head": "not visible", "body": "brown", "headMatchesBody": "not visible"}], "note": "The person remains in place with the camel."}, {"people": 1, "animals": [{"looksLike": "camel", "head": "not visible", "body": "brown", "headMatchesBody": "not visible"}], "note": "The scene continues with the person and camel."}, {"people": 1, "animals": [{"looksLike": "camel", "head": "not visible", "body": "brown", "headMatchesBody": "not visible"}], "note": "The person turns slightly toward the camera."}, {"people": 1, "animals": [{"looksLike": "camel", "head": "white and brown", "body": "brown", "headMatchesBody": "yes"}], "note": "The camel's head finally becomes visible behind the person."}], "sameKind": {"answer": "yes", "reason": "The person and camel remain the same throughout all frames."}, "bodiesIntact": {"answer": "yes", "reason": "All bodies remain whole and separate without merging or breaking."}};
const sh8: ClipReply = {"frames": [{"people": 1, "animals": [{"looksLike": "camel", "head": "brown, small head", "body": "brown", "headMatchesBody": "yes"}], "note": "one person riding a camel in a desert"}, {"people": 2, "animals": [{"looksLike": "camel", "head": "brown, small head", "body": "brown", "headMatchesBody": "yes"}], "note": "a second person appears walking beside the camel"}, {"people": 2, "animals": [{"looksLike": "camel", "head": "brown, small head", "body": "brown", "headMatchesBody": "yes"}], "note": "two people and a camel walking together"}, {"people": 2, "animals": [{"looksLike": "camel", "head": "brown, small head", "body": "brown", "headMatchesBody": "yes"}], "note": "two people and a camel continuing to walk"}, {"people": 2, "animals": [{"looksLike": "camel", "head": "brown, small head", "body": "brown", "headMatchesBody": "yes"}], "note": "two people and a camel walking in the desert"}], "sameKind": {"answer": "yes", "reason": "the camel and people remain consistent throughout all frames"}, "bodiesIntact": {"answer": "yes", "reason": "all figures and bodies remain intact and separate without fusing"}};

const animal = (looksLike: string, head: string, body = "brown", headMatchesBody: "yes" | "no" | "not visible" = "yes") => ({ looksLike, head, body, headMatchesBody });
const frames = (people: number[], animals: ReturnType<typeof animal>[][]): ClipReply => ({
  frames: people.map((p, i) => ({ people: p, animals: animals[i] ?? [], note: "" })),
  sameKind: { answer: "yes", reason: "same" }, bodiesIntact: { answer: "yes", reason: "intact" },
});
const clean = frames([1, 1, 1, 1, 1], Array(5).fill([animal("dog", "brown head, floppy ears")]));
const verdict = (score: ShotVerdict["score"] = "green"): ShotVerdict => ({ score, sameFace: 10, outfitMatches: true, settingConsistent: true, reason: "consistent", medium: "photograph", criteria: { identity: 10, outfit: 10, setting: 10, style: 10, realism: 10, anatomy: 10, artifacts: 10 }, people: 1, samePersonRepeated: false });

describe("clip check over time (Desert Sunset item 4)", () => {
  it("fails sh7 from the saved reply: a head in a colour its body never had appears in the last frame", () => {
    const { hard } = clipProblems(sh7, plan);
    expect(hard).toHaveLength(1);
    expect(hard[0]).toMatch(/^an animal's head appears in frame 5/);
  });

  it("fails sh8 from the saved reply: a second person appears mid-clip", () => {
    expect(clipProblems(sh8, plan).hard).toEqual(["people per frame 1,2,2,2,2: a body appears, vanishes, splits or merges mid-clip (1 planned)"]);
  });

  it("passes a clip whose bodies stay the same", () => {
    expect(clipProblems(clean, clipPlanFor([{ description: "Ana: hiker" }, { description: "Rex: dog", kind: "animal" }], 1, 5))).toEqual({ hard: [], soft: [] });
  });

  it("a lighter muzzle seen from the first frame is not a new head", () => {
    const r = frames([1, 1, 1, 1, 1], Array(5).fill([animal("dog", "brown with a white muzzle")]));
    expect(clipProblems(r, plan).hard).toEqual([]);
  });

  it("fails a species change, a head the judge says is not its own, sameKind or bodiesIntact no", () => {
    const species = frames([1, 1, 1, 1, 1], [[animal("dog", "brown")], [animal("dog", "brown")], [animal("dog", "brown")], [animal("cat", "brown")], [animal("cat", "brown")]]);
    expect(clipProblems(species, plan).hard[0]).toMatch(/^an animal changes species in frame 4: dog -> cat/);
    const notOwn = frames([1, 1, 1, 1, 1], [[animal("dog", "brown")], [animal("dog", "brown")], [animal("dog", "brown")], [animal("dog", "brown")], [animal("dog", "brown", "brown", "no")]]);
    expect(clipProblems(notOwn, plan).hard[0]).toMatch(/^an animal's head does not match its body in frame 5/);
    expect(clipProblems({ ...clean, sameKind: { answer: "no", reason: "frame 4 head changes" } }, plan).hard).toEqual(["a body changes kind mid-clip: frame 4 head changes"]);
    expect(clipProblems({ ...clean, bodiesIntact: { answer: "no", reason: "frame 3 two bodies merge" } }, plan).hard).toEqual(["bodies merge or split: frame 3 two bodies merge"]);
  });

  it("an animal that appears or vanishes mid-clip is hard; the same wrong count in every frame is soft (the keyframe's)", () => {
    const appears = frames([1, 1, 1, 1, 1], [[], [], [animal("dog", "brown")], [animal("dog", "brown")], [animal("dog", "brown")]]);
    expect(clipProblems(appears, plan).hard[0]).toMatch(/^animals per frame 0,0,1,1,1/);
    const extra = frames([2, 2, 2, 2, 2], Array(5).fill([animal("dog", "brown")]));
    expect(clipProblems(extra, plan)).toEqual({ hard: [], soft: ["2 people in every frame, 1 planned"] });
    // an empty landscape (Desert Sunset sh6): an animal in every frame came with the keyframe
    expect(clipProblems(clean, clipPlanFor([], 0, 5)).soft).toEqual(["1 people in every frame, 0 planned", "1 animals in every frame, 0 planned"]);
  });

  it("applyClipCheck: hard -> red with the clip reason, soft -> amber only from green, model kept", () => {
    const red = applyClipCheck(verdict(), sh8, plan, "gemini-3.5-flash-lite");
    expect(red.score).toBe("red");
    expect(red.reason).toMatch(/^clip: people per frame 1,2,2,2,2/);
    expect(red.clip.model).toBe("gemini-3.5-flash-lite");
    const soft = frames([2, 2, 2, 2, 2], Array(5).fill([animal("dog", "brown")]));
    expect(applyClipCheck(verdict(), soft, plan).score).toBe("amber");
    expect(applyClipCheck(verdict("red"), soft, plan).score).toBe("red");
    expect(applyClipCheck(verdict(), clean, plan).score).toBe("green");
  });

  it("checkClipReply wants one description per frame", () => {
    expect(checkClipReply(clean, 5)).toEqual([]);
    expect(checkClipReply(clean, 4)[0]).toMatch(/has 5 entries; give exactly 4/);
  });

  it("species and colours", () => {
    expect(sameSpecies("dromedary camel", "camel")).toBe(true);
    expect(sameSpecies("horse", "camel")).toBe(false);
    expect(sameSpecies("dogs", "dog")).toBe(true);
    expect([...colourFamilies("white and brown")].sort()).toEqual(["warm", "white"]);
    expect(colourFamilies("dark, in shadow").size).toBe(0); // light words are not colours
    expect(headClashes("white head", "tan")).toBe(true);
    expect(headClashes("light tan head", "brown")).toBe(false);
    expect(headClashes("not visible", "brown")).toBe(false);
  });

  it("the plan: people and animals from the references, planned people without one, objects left out", () => {
    expect(clipPlanFor([{ description: "Rider: a traveler", kind: "person" }, { description: "Camel: big", kind: "animal" }, { description: "Red Door: wood", kind: "object" }], 2, 5)).toEqual({
      frames: 5,
      subjects: [{ name: "Rider", kind: "person", count: 1 }, { name: "Camel", kind: "animal", count: 1 }, { name: "other planned people", kind: "person", count: 1 }],
    });
    expect(subjectName("no name here", "person 1")).toBe("person 1");
  });

  it("CLIP_RETAKE is off by default; judgedBy names the model (claude for any Claude model)", () => {
    expect(clipRetakeOn({})).toBe(false);
    expect(clipRetakeOn({ CLIP_RETAKE: "0" })).toBe(false);
    expect(clipRetakeOn({ CLIP_RETAKE: "1" })).toBe(true);
    expect(judgedBy("gemini-3.5-flash")).toBe("gemini-3.5-flash");
    expect(judgedBy("gemini-3.5-flash-lite")).toBe("gemini-3.5-flash-lite");
    expect(judgedBy("claude-sonnet-5-5")).toBe("claude");
    expect(judgedBy(undefined)).toBe("unknown");
  });
});

describe("B4 best-of-2 switch", () => {
  it("BEST_OF=2 only (default 1 take); hero or a Part 8 big move only", async () => {
    const { bestOfTakes, bestOfShot } = await import("./clipCheck");
    expect(bestOfTakes({})).toBe(1);
    expect(bestOfTakes({ BEST_OF: "2" })).toBe(2);
    expect(bestOfTakes({ BEST_OF: "3" })).toBe(1);
    expect(bestOfShot({ BEST_OF: "2" }, { hero: true })).toBe(true);
    expect(bestOfShot({ BEST_OF: "2" }, { move: "fpv" })).toBe(true);
    expect(bestOfShot({ BEST_OF: "2" }, { move: "static", move2: "crash_zoom_in" })).toBe(true);
    expect(bestOfShot({ BEST_OF: "2" }, { move: "push_in" })).toBe(false);
    expect(bestOfShot({}, { hero: true })).toBe(false);
    expect(bestOfShot({ BEST_OF: "2" }, undefined)).toBe(false);
  });
});
