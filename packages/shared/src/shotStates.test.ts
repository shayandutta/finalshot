import { describe, expect, it } from "vitest";
import { ShotListSchema, type ShotList } from "./shotList";
import { checkComposition, resolveSpec, wardrobeStateFor } from "./shotSpec";
import { compileKeyframePrompt, compileVideoPrompt } from "./compilePrompt";
import { keyframeGateProblems, type ShotVerdict } from "./continuity";
import { heldObjects, mergeStates, poseKey, wardrobeStatesIn } from "./shotStates";

/** Constructed plans (no film plan JSON): a keeper with a lantern; a woman in a hooded parka. */
const plan = (shots: { id: string; firstFrame: string; spec?: Record<string, unknown>; locationId?: string; camera?: string }[], appearance: Record<string, unknown> = {}): ShotList => ShotListSchema.parse({
  title: "Lantern",
  characters: [{ id: "c1", name: "Mira", description: "A keeper in her sixties.",
    appearance: { face: "lined face", hair: "grey bun", build: "slight", outfit: "a dark green parka with the hood up", footwear: "rubber boots", ...appearance } }],
  subjects: [],
  locations: [{ id: "l1", name: "Lighthouse Gallery", description: "The iron gallery round the lamp.", interior: false, light: "Blue hour, wind." }, { id: "l2", name: "Cliff Path", description: "A grassy cliff path.", interior: false, light: "Blue hour." }],
  shots: shots.map((s, i) => ({ order: i + 1, characterIds: ["c1"], subjectIds: [], locationId: s.locationId ?? "l1", camera: s.camera ?? (i % 2 ? "medium" : "wide"), action: "She looks out to sea.", ...s })),
});

describe("held props, wardrobe states, pose (Shayan 2026-11-23)", () => {
  it("finds what a person holds; body parts and breath are not objects", () => {
    expect(heldObjects("She holds a red umbrella over him")).toEqual(["red umbrella"]);
    expect(heldObjects("Mira carries the brass lantern into the dark")).toEqual(["brass lantern"]);
    expect(heldObjects("He raises his hand to wave; holding her breath")).toEqual([]);
  });
  it("reads wardrobe states; a later state replaces an earlier one of the same item", () => {
    expect(wardrobeStatesIn("a dark green parka with the hood up, round glasses worn")).toEqual(["hood up", "glasses on"]);
    expect(wardrobeStatesIn("grey hoodie with the hood down; sleeves rolled up; an unbuttoned coat")).toEqual(["hood down", "sleeves rolled up", "coat open"]);
    expect(mergeStates(["hood up", "glasses on"], ["hood down"])).toEqual(["hood down", "glasses on"]);
  });
  it("the wardrobe state comes from the sheet, carries over, and changes only where a shot says so; prompts carry it", () => {
    const l = plan([{ id: "a", firstFrame: "Mira stands at the rail." }, { id: "b", firstFrame: "Mira lowers her hood.", spec: { wardrobeState: [{ characterId: "c1", state: "hood down" }] } }, { id: "c", firstFrame: "Mira walks the path.", locationId: "l2" }]);
    const c = l.characters[0]!;
    expect(wardrobeStateFor(l, l.shots[0]!, c)).toBe("hood up");
    expect(wardrobeStateFor(l, l.shots[1]!, c)).toBe("hood down");
    expect(wardrobeStateFor(l, l.shots[2]!, c)).toBe("hood down");
    const spec = resolveSpec(l, l.shots[0]!);
    expect(spec.wardrobe[0]!.state).toBe("hood up");
    expect(compileKeyframePrompt(spec)).toContain("Wardrobe state, as in the shots before: hood up");
    expect(compileVideoPrompt(spec)).toContain("hood up throughout");
    // no state named anywhere: the field is left out (older specs keep their hashes)
    const plain = plan([{ id: "a", firstFrame: "Mira stands." }], { outfit: "a dark green parka" });
    expect(resolveSpec(plain, plain.shots[0]!).wardrobe[0]).not.toHaveProperty("state");
  });
  it("a held prop goes on the spec and into both prompts", () => {
    const l = plan([{ id: "a", firstFrame: "Mira holds a brass lantern at her side." }]);
    const spec = resolveSpec(l, l.shots[0]!);
    expect(spec.held).toEqual(["brass lantern"]);
    expect(compileKeyframePrompt(spec)).toContain("The brass lantern is held in a hand");
    expect(compileVideoPrompt(spec)).toContain("The brass lantern stays in the hand");
  });
  it("pose: the same pose twice in a row at one place is reported; another place or another pose is fine", () => {
    expect(poseKey("She raises the lantern high")).toBe(poseKey("Mira holds the lantern high above her head"));
    const twice = plan([{ id: "a", firstFrame: "Mira raises the lantern high." }, { id: "b", firstFrame: "Mira holds the lantern high over her head." }]);
    expect(checkComposition(twice).some((e) => /same pose/.test(e) && e.includes("b"))).toBe(true);
    const moved = plan([{ id: "a", firstFrame: "Mira raises the lantern high." }, { id: "b", firstFrame: "Mira raises the lantern high.", locationId: "l2" }]);
    expect(checkComposition(moved).some((e) => /same pose/.test(e))).toBe(false);
    const varied = plan([{ id: "a", firstFrame: "Mira raises the lantern high." }, { id: "b", firstFrame: "Mira kneels, the lantern on the iron floor." }]);
    expect(checkComposition(varied).some((e) => /same pose/.test(e))).toBe(false);
    const explicit = plan([{ id: "a", firstFrame: "Mira raises the lantern.", spec: { pose: "kneeling" } }, { id: "b", firstFrame: "Mira raises the lantern.", spec: { pose: "standing at the rail" } }]);
    expect(checkComposition(explicit).some((e) => /same pose/.test(e))).toBe(false);
  });
  it("handHold / wardrobeState: soft on the first try, hard after a retry", () => {
    const v = { score: "amber", medium: "photograph", people: 1, samePersonRepeated: false, reason: "r", checks: { handHold: { answer: "no", reason: "umbrella floats, both hands down" }, wardrobeState: { answer: "no", reason: "hood down" } } } as unknown as ShotVerdict;
    expect(keyframeGateProblems(v, 1, { attempt: 1 })).toEqual(["handHold doesn't match the plan: umbrella floats, both hands down", "wardrobeState doesn't match the plan: hood down"]);
    expect(keyframeGateProblems(v, 1, { attempt: 2 })).toEqual(["handHold still wrong after a retry: umbrella floats, both hands down", "wardrobeState still wrong after a retry: hood down"]);
  });
});
