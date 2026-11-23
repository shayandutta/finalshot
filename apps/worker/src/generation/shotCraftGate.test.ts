import { describe, expect, it } from "vitest";
import { continuityPrompt } from "@frameloop/llm";
import { keyframeGateProblems, resolveSpec, scoreShot, ShotListSchema, subjectScaleProblem, type ContinuityReply } from "@frameloop/shared";
import { missingCounts } from "../continuity/judge";
import { isSoftProblem, keyframeJudgeInput, startStateText } from "./keyframeGate";
import { buildGenInput } from "./prompt";
import { stateConflictRefs } from "./referencePolicy";

/** Part 2 (judge v18), pure: no DB, no LLM. Red Umbrella CONSTRUCTED from Shayan's description (no saved plan here). */
const img = Buffer.from("png");
const yes = (reason: string) => ({ answer: "yes" as const, reason });
const reply = (over: Partial<ContinuityReply> = {}): ContinuityReply => ({
  medium: "photograph", mediumConsistent: true, people: 1, samePersonRepeated: false, interior: false,
  checks: { photograph: yes("real"), peopleCount: yes("one"), cameraSize: yes("wide"), pose: yes("ok"), action: yes("ok"), setting: yes("street"), identity: yes("same"), outfit: yes("same"), anatomy: yes("ok") },
  reason: "consistent", ...over,
});
const plan = ShotListSchema.parse({
  title: "Red Umbrella",
  characters: [{ id: "c1", name: "Man", description: "A man.", appearance: { face: "beard", hair: "dark", build: "average", outfit: "grey coat", footwear: "black shoes" } }],
  subjects: [{ id: "s1", kind: "object", name: "Red Umbrella", description: "A large open red umbrella." }],
  locations: [{ id: "l1", name: "City Street", description: "A wet street at night.", interior: false }, { id: "l2", name: "Flat", description: "A small living room.", interior: true }],
  shots: [{ id: "sh1", order: 1, characterIds: ["c1"], subjectIds: ["s1"], locationId: "l1", camera: "wide", framingText: "small in the frame",
    firstFrame: "Wide shot; the man stands holding a closed red umbrella.", action: "He opens the umbrella.", scriptText: "A man stands holding a closed red umbrella. He opens it." }],
});
const spec = resolveSpec(plan, plan.shots[0]!);

describe("Part 2 item 3: small in the frame <= 20% of the frame's height", () => {
  it("over 20% is soft on the first try and hard after", () => {
    expect(subjectScaleProblem(15, 20)).toBeUndefined();
    const first = subjectScaleProblem(35, 20, 1)!;
    const later = subjectScaleProblem(35, 20, 2)!;
    expect(isSoftProblem(first)).toBe(true);
    expect(isSoftProblem(later)).toBe(false);
    expect(subjectScaleProblem(35, undefined)).toBeUndefined(); // not asked
  });
  it("the judge is asked for the height when the spec says small, and must answer it", () => {
    const { input, gateOpts } = keyframeJudgeInput({ image: img, params: { action: "a", camera: "wide", people: 1, spec }, sheets: [], attempt: 2 });
    expect(input.subjectScale).toBe(true);
    expect(gateOpts).toMatchObject({ subjectMaxPct: 20, attempt: 2 });
    expect(missingCounts(input, {})).toEqual([expect.stringMatching(/subjectHeightPct/)]);
    const v = scoreShot(reply({ subjectHeightPct: 40 }));
    expect(keyframeGateProblems(v, 1, gateOpts)).toEqual([expect.stringMatching(/^subject too large: 40%/)]);
    expect(continuityPrompt({ characters: [], action: "a", subjectScale: true })).toContain('planned SMALL in the frame: answer "subjectHeightPct"');
  });
});

describe("Part 2 item 4: the START state", () => {
  it("the judge is asked whether the image shows the start (closed umbrella, one of it, not yet opened)", () => {
    const text = startStateText(spec)!;
    expect(text).toBe("Wide shot; the man stands holding a closed red umbrella; the Red Umbrella is closed (exactly one Red Umbrella). Not yet: He opens it");
    const { input } = keyframeJudgeInput({ image: img, params: { action: "a", camera: "wide", people: 1, spec }, sheets: [] });
    expect(input.startState).toBe(text);
    expect(continuityPrompt({ characters: [], action: "a", startState: text })).toContain(`THE START STATE (answer "startState"): ${text}`);
    expect(isSoftProblem("startState doesn't match the plan: umbrella already open")).toBe(true);
  });
  it("the open-umbrella reference is not sent; the prompt has no Image line for it", () => {
    const sheet = { id: "n1", type: "character_sheet", planKey: "s1", params: { kind: "object", description: "Red Umbrella: A large open red umbrella." }, outputKey: "k.png" };
    const person = { id: "n2", type: "character_sheet", planKey: "c1", params: { kind: "person", description: "Man: a man" }, outputKey: "p.png" };
    expect(stateConflictRefs(spec, [sheet, person])).toEqual([sheet]);
    expect(stateConflictRefs(undefined, [sheet])).toEqual([]);
    const node = { id: "kf", type: "shot_keyframe", seed: 1, params: { firstFrame: spec.actionStart, action: spec.action, spec } };
    const out = buildGenInput(node as never, [person, { ...sheet, textOnly: true }] as never, [img]);
    expect(out.prompt).toContain("Image 1 is a face reference");
    expect(out.prompt).not.toMatch(/Image 2/);
    expect(out.prompt).toContain("In the frame: Red Umbrella, closed at this instant: A large closed red umbrella");
  });
});

describe("Part 2 items 5 and 6: prop truth, production equipment, dressed interiors", () => {
  it("production equipment in frame is a HARD fail", () => {
    const v = scoreShot(reply({ checks: { ...reply().checks, equipment: { answer: "no", reason: "a light stand at frame left" } } }));
    const problems = keyframeGateProblems(v, 1);
    expect(problems).toEqual(["equipment doesn't match the plan: a light stand at frame left"]);
    expect(isSoftProblem(problems[0]!)).toBe(false);
    expect(keyframeJudgeInput({ image: img, params: { action: "a", camera: "wide", people: 0 }, sheets: [] }).input.equipment).toBe(true);
  });
  it("a hero prop in the wrong colour: soft on the first try, hard after; a copy stays hard", () => {
    const v = scoreShot(reply({ objects: [{ item: "Red Umbrella", count: 1, colour: "no", reason: "the umbrella is blue" }] }));
    const first = keyframeGateProblems(v, 1, { attempt: 1 });
    expect(first).toEqual(["prop colour doesn't match the plan: Red Umbrella (the umbrella is blue)"]);
    expect(isSoftProblem(first[0]!)).toBe(true);
    expect(isSoftProblem(keyframeGateProblems(v, 1, { attempt: 2 })[0]!)).toBe(false);
    const two = scoreShot(reply({ objects: [{ item: "Red Umbrella", count: 2, colour: "yes", reason: "two umbrellas" }] }));
    expect(isSoftProblem(keyframeGateProblems(two, 1)[0]!)).toBe(false);
  });
  it("an interior's place check says it must be furnished and lived-in", () => {
    const inside = { ...plan, shots: [{ ...plan.shots[0]!, locationId: "l2", scriptText: undefined }] };
    const s = resolveSpec(inside, inside.shots[0]!);
    const { input } = keyframeJudgeInput({ image: img, params: { action: "a", firstFrame: "He sits.", camera: "medium", people: 1, spec: s }, sheets: [], location: { params: { name: "Flat", description: "A small living room.", interior: true } } });
    expect(input.placeTruth).toMatch(/an interior, furnished and lived-in \(lived-in and fully furnished: practical lamps switched on.*an empty, bare or derelict room is "no"/);
  });
});

describe("held props + wardrobe state in the keyframe gate (Shayan 2026-11-23)", () => {
  it("first try soft (regenerate, may still be picked), after a retry hard (never picked)", () => {
    expect(isSoftProblem("handHold doesn't match the plan: the umbrella floats, both hands down")).toBe(true);
    expect(isSoftProblem("wardrobeState doesn't match the plan: hood down")).toBe(true);
    expect(isSoftProblem("handHold still wrong after a retry: the umbrella floats")).toBe(false);
    expect(isSoftProblem("wardrobeState still wrong after a retry: hood down")).toBe(false);
    // prop colour (item 9, unchanged): soft first, hard after
    expect(isSoftProblem("prop colour doesn't match the plan: Red Umbrella (blue)")).toBe(true);
    expect(isSoftProblem("wrong prop colour again after a retry: Red Umbrella (blue)")).toBe(false);
  });
});
