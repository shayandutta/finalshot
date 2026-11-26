import { describe, expect, it } from "vitest";
import { keyframeGateProblems, type ShotVerdict } from "@frameloop/shared";
import { missingCounts } from "../continuity/judge";
import { isSoftProblem, keyframeJudgeInput, referenceGateProblems, referenceJudgeInput, withBodyCount } from "./keyframeGate";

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

describe("judge v16 (Desert Sunset item 3): keyframes count animals", () => {
  const beast = { params: { description: "Beast: a grey beast", kind: "animal" }, image: img };
  it("the animals are counted by a separate call on the keyframe ALONE (no plan, no references) and compared with the plan", () => {
    const { input, gateOpts, count } = keyframeJudgeInput({ image: img, params: { action: "she rides the beast", camera: "medium", people: 1 }, sheets: [maeve, beast], model: "m", projectId: "p" });
    // the big judge (it sees the plan) is not asked to count: it counted what the plan said
    expect(input.creatures).toBeUndefined();
    expect(input.animalsPlanned).toBeUndefined();
    expect(input.objects).toBeUndefined();
    expect(count).toEqual({ image: img, model: "m", projectId: "p" });
    expect(gateOpts.animals).toEqual({ planned: 1, allowance: 0 });
    expect(gateOpts.creatureLabel).toBe("animal");
  });
  it("the body count makes a two-headed planned animal and an unplanned animal HARD gate problems", () => {
    const one = { kind: "beast", heads: 1, bodies: 1, legs: 4, expectedLegs: 4, whole: true, reason: "head at the left" };
    const base: ShotVerdict = { score: "green", sameFace: 10, outfitMatches: true, settingConsistent: true, reason: "ok", medium: "photograph", criteria: { identity: 10, outfit: 10, setting: 10, style: 10, realism: 10, anatomy: 10, artifacts: 10 }, people: 1, samePersonRepeated: false };
    const rides = keyframeJudgeInput({ image: img, params: { action: "she rides the beast", camera: "medium", people: 1 }, sheets: [maeve, beast] });
    const twoHeads = withBodyCount(base, { people: 1, animals: [{ ...one, heads: 2, reason: "heads at both ends" }] });
    const problems = keyframeGateProblems(twoHeads, 1, rides.gateOpts);
    expect(problems).toEqual(["animal beast anatomy: 2 heads, 1 expected (heads at both ends)"]);
    expect(problems.every((p) => !isSoftProblem(p))).toBe(true);
    expect(keyframeGateProblems(withBodyCount(base, { people: 1, animals: [one] }), 1, rides.gateOpts)).toEqual([]);
    expect(keyframeGateProblems(withBodyCount(base, { people: 1, animals: [] }), 1, rides.gateOpts)).toEqual(["animal missing: 0 in frame, 1 planned"]);
    const empty = keyframeJudgeInput({ image: img, params: { action: "the sun sets", camera: "wide", people: 0 }, sheets: [], location: field });
    const animalInEmpty = keyframeGateProblems(withBodyCount({ ...base, people: 0 }, { people: 0, animals: [one] }), 0, empty.gateOpts);
    expect(animalInEmpty).toEqual(["animal not planned: 1 animal in frame, 0 planned"]);
    expect(animalInEmpty.every((p) => !isSoftProblem(p))).toBe(true);
  });
  it("an empty landscape plans 0 animals (an animal in it is a hard fail); one-shot text subjects widen the allowance", () => {
    const empty = keyframeJudgeInput({ image: img, params: { action: "the sun sets", camera: "wide", people: 0 }, sheets: [], location: field });
    expect(empty.gateOpts.animals).toEqual({ planned: 0, allowance: 0 });
    expect(keyframeJudgeInput({ image: img, params: { action: "a", camera: "wide", people: 0, others: ["a flock overhead"] }, sheets: [] }).gateOpts.animals).toEqual({ planned: 0, allowance: 1 });
  });
  it("the repair rule: a judge asked to count must answer the counts", () => {
    expect(missingCounts({ animalsPlanned: 0 }, {})).toHaveLength(1);
    expect(missingCounts({ animalsPlanned: 0 }, { animals: 0 })).toEqual([]);
    expect(missingCounts({ creatures: ["Beast: a grey beast"] }, { creatures: [] })).toHaveLength(1);
    expect(missingCounts({}, {})).toEqual([]);
  });
});

describe("judge v16 (Desert Sunset item 1): references are counted before any keyframe uses them", () => {
  const two = (over: Partial<ShotVerdict> = {}): ShotVerdict => ({
    score: "green", sameFace: 10, outfitMatches: true, settingConsistent: true, reason: "ok", medium: "photograph",
    criteria: { identity: 10, outfit: 10, setting: 10, style: 10, realism: 10, anatomy: 10, artifacts: 10 }, people: 0, samePersonRepeated: false, ...over,
  });
  it("an animal reference asks: one animal, standing in side profile, its heads/bodies/legs, no other animal, plain backdrop", () => {
    const r = referenceJudgeInput({ type: "character_sheet", params: { kind: "animal", description: "Beast: a grey beast" }, image: img });
    expect(r.reference).toBe("animal");
    expect(r.planned).toBe(0);
    expect(r.input.action).toMatch(/one animal alone, standing, its whole body in side profile/);
    expect(r.input.creatures).toEqual(["Beast: a grey beast"]);
    expect(r.input.animalsPlanned).toBe(1);
    expect(r.input.backdrop).toBe(true);
    expect(r.gateOpts).toEqual({ reference: "animal", animals: { planned: 1 }, creatureLabel: "animal" });
  });
  it("a two-headed animal reference FAILS (counts), and so does one whose anatomy is 'no' (that answer was ignored before)", () => {
    const r = referenceJudgeInput({ type: "character_sheet", params: { kind: "animal", description: "Beast: a grey beast" }, image: img });
    const heads = two({ animals: 1, creatures: [{ item: "Beast", count: 1, heads: 2, bodies: 1, legs: 4, expectedLegs: 4, whole: true, reason: "two necks, two heads" }] });
    expect(referenceGateProblems(heads, r)).toEqual(["animal Beast anatomy: 2 heads, 1 expected (two necks, two heads)"]);
    const anatomy = two({ animals: 1, checks: { anatomy: { answer: "no", reason: "two heads" } } as never });
    expect(referenceGateProblems(anatomy, r)).toEqual(["anatomy doesn't match the plan: two heads"]);
    expect(referenceGateProblems(two({ animals: 2 }), r)).toEqual(["animal not planned: 2 animals in frame, 1 planned"]);
    expect(referenceGateProblems(two({ animals: 1, people: 1 }), r)).toEqual(["1 person in frame, 0 planned"]);
    expect(referenceGateProblems(two({ animals: 1, creatures: [{ item: "Beast", count: 1, heads: 1, bodies: 1, legs: 4, expectedLegs: 4, whole: true, reason: "ok" }] }), r)).toEqual([]);
  });
  it("a person reference counts the person's body and allows no animal; a place plate is unchanged", () => {
    const p = referenceJudgeInput({ type: "character_sheet", params: { kind: "person", description: "Mara: a hiker" }, image: img });
    expect(p.reference).toBe("character");
    expect(p.input.creatures).toEqual(["Mara: a hiker"]);
    expect(p.input.animalsPlanned).toBe(0);
    expect(referenceGateProblems(two({ people: 1, animals: 0, creatures: [{ item: "Mara", count: 1, heads: 1, bodies: 1, legs: 2, expectedLegs: 2, whole: true, reason: "ok" }] }), p)).toEqual([]);
    expect(referenceGateProblems(two({ people: 1, animals: 1 }), p)).toEqual(["animal not planned: 1 animal in frame, 0 planned"]);
    const plate = referenceJudgeInput({ type: "location_ref", params: { description: "A field" }, image: img });
    expect(plate.input.animalsPlanned).toBeUndefined();
    expect(plate.input.creatures).toBeUndefined();
    expect(plate.input.backdrop).toBeUndefined();
    expect(plate.gateOpts).toEqual({ reference: "place" });
  });
  it("an object reference must show its one object", () => {
    const o = referenceJudgeInput({ type: "character_sheet", params: { kind: "object", description: "Lamp: a brass lamp" }, image: img });
    expect(o.input.objects).toEqual(["Lamp: a brass lamp"]);
    expect(referenceGateProblems(two({ animals: 0, objects: [{ item: "Lamp", count: 2, reason: "two lamps" }] }), o)).toEqual(["2 × Lamp in frame, 1 planned (two lamps)"]);
    expect(referenceGateProblems(two({ animals: 0, objects: [{ item: "Lamp", count: 0, reason: "none" }] }), o)).toEqual(["object missing: Lamp not in the reference (none)"]);
  });
});

describe("A2 (batch 2): a place with everyday life", () => {
  const street = { params: { name: "High Street", description: "High Street: a wet city street with shops", interior: false, life: { items: ["pedestrians walking past", "cars passing"], density: "lively" as const } }, image: img };
  it("background people are expected: crowd + the life text go to the judge, even when the shot says alone", () => {
    const { input, gateOpts } = keyframeJudgeInput({ image: img, params: { action: "she walks alone to the corner", camera: "wide", people: 1 }, sheets: [maeve], location: street });
    expect(input.crowd).toBe(true);
    expect(input.life).toBe("pedestrians walking past, cars passing");
    expect(gateOpts.crowd).toBe(true);
    expect(input.equipment).toBe(true); // production equipment still fails
  });
  it("only the main people count; a copy of a main person still fails", () => {
    const { gateOpts } = keyframeJudgeInput({ image: img, params: { action: "a", camera: "wide", people: 1 }, sheets: [maeve], location: street });
    const v = (over: Partial<ShotVerdict>): ShotVerdict => ({ score: "green", sameFace: 10, outfitMatches: true, settingConsistent: true, reason: "ok", medium: "photograph", criteria: {} as ShotVerdict["criteria"], people: 7, samePersonRepeated: false, checks: { peopleCount: { answer: "yes", reason: "one main person" } } as ShotVerdict["checks"], ...over });
    expect(keyframeGateProblems(v({}), 1, gateOpts)).toEqual([]);
    expect(keyframeGateProblems(v({ samePersonRepeated: true }), 1, gateOpts)[0]).toMatch(/the same person appears/);
    expect(keyframeGateProblems(v({ checks: { peopleCount: { answer: "yes", reason: "x" }, equipment: { answer: "no", reason: "a light stand" } } as ShotVerdict["checks"] }), 1, gateOpts)).toContain("equipment doesn't match the plan: a light stand");
  });
  it("a plate with life is judged as a place where bystanders belong", () => {
    const r = referenceJudgeInput({ type: "location_ref", params: { description: "High Street", life: { items: ["pedestrians walking past"], density: "lively" } }, image: img });
    expect(r.crowd).toBe(true);
    expect(r.input.action).toBe("Reference photo of a place where bystanders belong (its everyday life: pedestrians walking past): High Street");
  });
  it("a place with no life keeps the strict count", () => {
    const ridge = { params: { description: "A rocky ridge", interior: false } };
    const { input } = keyframeJudgeInput({ image: img, params: { action: "a", camera: "wide", people: 1 }, sheets: [maeve], location: ridge });
    expect(input.crowd).toBeUndefined();
    expect(input.life).toBeUndefined();
  });
});

describe("batch 2: background people react to the hero", () => {
  it("spec.crowd 'reacts' makes reacting background people allowed (crowd + reacts in the judge input)", () => {
    const spec = { crowd: "reacts", wardrobe: [], actionStart: "she runs", negatives: [] } as unknown as NonNullable<Parameters<typeof keyframeJudgeInput>[0]["params"]["spec"]>;
    const { input, gateOpts } = keyframeJudgeInput({ image: img, params: { action: "she runs through the market", camera: "wide", people: 1, spec }, sheets: [maeve] });
    expect(input.reacts).toBe(true);
    expect(input.crowd).toBe(true);
    expect(gateOpts.crowd).toBe(true);
  });
});

describe("F (batch 2): ensemble extras", () => {
  it("a place's extras are allowed, listed for the judge, never main people", () => {
    const bus = { params: { name: "Bus", description: "Bus: the lower deck", interior: true, extras: ["an old man in a flat cap"] } };
    const { input, gateOpts } = keyframeJudgeInput({ image: img, params: { action: "she sits alone", camera: "medium", people: 1 }, sheets: [maeve], location: bus });
    expect(input.extras).toEqual(["an old man in a flat cap"]);
    expect(input.crowd).toBe(true);
    expect(gateOpts.crowd).toBe(true);
    expect(referenceJudgeInput({ type: "location_ref", params: { description: "Bus", extras: ["x"] }, image: img }).crowd).toBe(true);
  });
});

describe("E (batch 2): declared surreal elements", () => {
  const spec = { wardrobe: [], actionStart: "she looks up", negatives: [], surreal: [{ element: "a humpback whale", behaviour: "floats in the sky above her", scale: "huge" }] } as unknown as NonNullable<Parameters<typeof keyframeJudgeInput>[0]["params"]["spec"]>;
  it("are listed for the judge and widen the animal allowance; an undeclared one is not", () => {
    const { input, gateOpts } = keyframeJudgeInput({ image: img, params: { action: "she looks up", camera: "wide", people: 1, spec }, sheets: [maeve], location: field });
    expect(input.surreal).toEqual(["a humpback whale: floats in the sky above her (huge)"]);
    expect(gateOpts.animals).toEqual({ planned: 0, allowance: 1 });
    expect(keyframeJudgeInput({ image: img, params: { action: "a", camera: "wide", people: 1 }, sheets: [maeve], location: field }).gateOpts.animals).toEqual({ planned: 0, allowance: 0 });
  });
  it("gap #17: an element that appears during the shot is not looked for in the keyframe (still in the allowance)", () => {
    const both = { ...spec, surreal: [...(spec as { surreal: unknown[] }).surreal, { element: "white wings", behaviour: "sprout from her back" }] } as typeof spec;
    const { input, gateOpts } = keyframeJudgeInput({ image: img, params: { action: "she looks up", camera: "wide", people: 1, spec: both }, sheets: [maeve], location: field });
    expect(input.surreal).toEqual(["a humpback whale: floats in the sky above her (huge)"]);
    expect(gateOpts.animals).toEqual({ planned: 0, allowance: 2 });
    const only = { ...spec, surreal: [{ element: "white wings", behaviour: "sprout from her back" }] } as typeof spec;
    expect(keyframeJudgeInput({ image: img, params: { action: "she looks up", camera: "wide", people: 1, spec: only }, sheets: [maeve], location: field }).input.surreal).toBeUndefined();
  });
  it("'surreal' is soft on the first try, hard after a retry; an undeclared animal still fails hard", () => {
    const v = (checks: Record<string, unknown>, animals = 0): ShotVerdict => ({ score: "green", sameFace: 10, outfitMatches: true, settingConsistent: true, reason: "ok", medium: "photograph", criteria: {} as ShotVerdict["criteria"], people: 1, samePersonRepeated: false, animals, checks: { peopleCount: { answer: "yes", reason: "1" }, ...checks } as ShotVerdict["checks"] });
    const first = keyframeGateProblems(v({ surreal: { answer: "no", reason: "no shadow under the whale" } }), 1, { animals: { planned: 0, allowance: 1 } });
    expect(first).toEqual(["surreal doesn't match the plan: no shadow under the whale"]);
    expect(isSoftProblem(first[0]!)).toBe(true);
    const again = keyframeGateProblems(v({ surreal: { answer: "no", reason: "pasted on" } }), 1, { animals: { planned: 0, allowance: 1 }, attempt: 2 });
    expect(isSoftProblem(again[0]!)).toBe(false);
    expect(keyframeGateProblems(v({}, 1), 1, { animals: { planned: 0, allowance: 1 } })).toEqual([]);
    expect(keyframeGateProblems(v({}, 1), 1, { animals: { planned: 0, allowance: 0 } })[0]).toMatch(/animal not planned/);
  });
});
