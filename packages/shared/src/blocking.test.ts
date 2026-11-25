/**
 * Ads gaps #2 / #3: scene blocking maps + coverage. The plan below stands in for the planner's reply (the "Return
 * Policy" kind of one-set comedy: a customer, a deadpan clerk, a boxed prop, a painted sign). $0, no model call.
 */
import { describe, expect, it } from "vitest";
import { blockingFor, blockingLines, checkBlocking, type Blocking } from "./blocking";
import { compileGeminiKeyframePrompt, compileKeyframePrompt } from "./compilePrompt";
import { checkShotList, ShotListSchema, type ShotList } from "./shotList";
import { resolveSpec } from "./shotSpec";

const person = (id: string, name: string) => ({ id, name, description: `${name}, fictional`, appearance: { face: "oval face", hair: "dark bob", build: "slim", outfit: "mustard coat", footwear: "loafers", accessories: [] } });
const MAP: Blocking = {
  locationId: "l1",
  positions: [{ id: "c1", where: "at the counter's front, left of the till", facing: "the clerk" }, { id: "c2", where: "behind the counter, centred under the sign", facing: "the customer" }],
  eyeLines: [{ from: "c1", to: "c2" }, { from: "c2", to: "c1" }],
  props: [{ name: "the boxed HUSBAND", where: "on the counter, right of the till" }],
  signage: [{ text: "EXCHANGE YOUR WEIGHT", where: "painted on the back wall" }],
  coverage: true,
};
type S = Partial<ShotList["shots"][number]> & { id: string };
const sh = (i: number, s: S) => ({ order: i + 1, characterIds: ["c1", "c2"], subjectIds: [], locationId: "l1", firstFrame: `frame ${s.id}`, action: "she pushes the box across", camera: "medium" as const, angle: "eye_level" as const, facing: "side" as const, cameraMove: "static" as const, weight: 2, durationSec: 4, motion: "live" as const, ...s });
const GOOD: S[] = [
  { id: "s1", camera: "wide", spec: { coverage: "master", size: "wide" } },
  { id: "s2", characterIds: ["c1"], spec: { coverage: "medium", size: "medium" } },
  { id: "s3", characterIds: [], firstFrame: "the boxed HUSBAND on the counter, tape peeling", action: "the box sits still", motion: "live", camera: "close", spec: { coverage: "insert", size: "extreme_close" } },
  { id: "s4", characterIds: ["c2"], camera: "close", action: "the clerk raises one eyebrow", spec: { coverage: "reaction", size: "close" } },
];
const plan = (shots: S[], blocking: Blocking[] | null = [MAP], extra: Partial<ShotList> = {}): ShotList => ShotListSchema.parse({
  title: "Return Policy", characters: [person("c1", "Mona"), person("c2", "The Clerk")], subjects: [],
  locations: [{ id: "l1", name: "Pastel returns shop", description: "a symmetrical pastel shop", interior: true }, { id: "l2", name: "Sunny street", description: "a sunny street", interior: false }],
  shots: shots.map((s, i) => sh(i, s)), ...(blocking ? { blocking } : {}), specVersion: 2, ...extra,
});
const map = (over: Partial<Blocking>) => [{ ...MAP, ...over }];

describe("checkBlocking", () => {
  it("the good plan passes, also inside checkShotList", () => {
    expect(checkBlocking(plan(GOOD))).toEqual([]);
    expect(checkShotList(plan(GOOD), { durations: false }).filter((e) => /blocking|coverage|master|insert|reaction/.test(e))).toEqual([]);
  });
  it("is a no-op for plans without blocking or coverage roles (every older plan)", () => {
    expect(checkBlocking(plan(GOOD.map((s) => ({ ...s, spec: {} })), null))).toEqual([]);
  });
  it("bad ids in the map", () => {
    const e = checkBlocking(plan(GOOD, map({ locationId: "l9" }))).join("\n");
    expect(e).toMatch(/names location "l9", which is not in locations/);
    expect(checkBlocking(plan(GOOD, map({ positions: [...MAP.positions, { id: "c7", where: "x" }] }))).join("\n")).toMatch(/places "c7", which is not a character/);
    expect(checkBlocking(plan(GOOD, map({ eyeLines: [{ from: "c9", to: "c1" }] }))).join("\n")).toMatch(/eye line from "c9", who has no position/);
  });
  it("everyone in a blocked shot has a position", () => {
    expect(checkBlocking(plan(GOOD, map({ positions: [MAP.positions[0]!] }))).join("\n")).toMatch(/shot s1 shows The Clerk in l1, but its blocking map gives them a no position/);
  });
  it("reactions and inserts belong to a scene", () => {
    const lone = checkBlocking(plan([...GOOD.slice(0, 2), { id: "s3", locationId: "l2", characterIds: ["c1"], spec: { coverage: "reaction" } }], [MAP])).join("\n");
    expect(lone).toMatch(/shot s3 is a reaction shot, but its place l2 has no blocking map/);
    const away = checkBlocking(plan([GOOD[0]!, { id: "x", locationId: "l2", characterIds: ["c1"], spec: {} }, { id: "s4", characterIds: ["c2"], spec: { coverage: "reaction" } }, { id: "y", locationId: "l2", characterIds: ["c1"], spec: {} }])).join("\n");
    expect(away).toMatch(/shot s4 is a reaction shot cut away from its scene/);
  });
  it("an insert names one of the scene's props or signs", () => {
    const e = checkBlocking(plan(GOOD.map((s) => (s.id === "s3" ? { ...s, firstFrame: "a teacup on a saucer" , action: "steam rises" } : s)))).join("\n");
    expect(e).toMatch(/insert shot s3 shows none of the scene's props or signs/);
  });
  it("coverage needs a wide master with everyone and 3+ roles", () => {
    expect(checkBlocking(plan(GOOD.map((s) => (s.id === "s1" ? { ...s, spec: { coverage: "medium", size: "wide" } } : s)))).join("\n")).toMatch(/no "master" shot/);
    expect(checkBlocking(plan(GOOD.map((s) => (s.id === "s1" ? { ...s, characterIds: ["c1"], spec: { coverage: "master", size: "close" } } : s)))).join("\n")).toMatch(/master shot s1 .* is "close"[\s\S]*leaves out The Clerk/);
    expect(checkBlocking(plan(GOOD.slice(0, 2))).join("\n")).toMatch(/use 2 coverage roles; cover the set from at least 3/);
  });
});

describe("the keyframe restates the blocking for each angle", () => {
  const p = plan(GOOD);
  const spec = (id: string) => resolveSpec(p, p.shots.find((s) => s.id === id)!);
  it("only the people in the shot, with the set's props and signs", () => {
    const lines = blockingLines(p, p.shots[1]!);
    expect(lines[0]).toBe("Blocking, the same in every angle of this scene: Mona at the counter's front, left of the till, facing the clerk");
    expect(lines).toContain("Eye lines: Mona looks at The Clerk");
    expect(lines).toContain("The set's props, always in the same places: the boxed HUSBAND on the counter, right of the till");
    expect(lines).toContain(`The set's signs, with exactly these words wherever they are in view: "EXCHANGE YOUR WEIGHT" painted on the back wall`);
  });
  it("reaches both keyframe prompts, and inserts / reactions say what they are", () => {
    expect(compileKeyframePrompt(spec("s1"))).toContain("Blocking, the same in every angle of this scene: Mona");
    expect(compileGeminiKeyframePrompt(spec("s3"))).toContain("An insert: a close detail of one of the set's props or signs");
    expect(compileGeminiKeyframePrompt(spec("s4"))).toContain("A reaction shot");
  });
  it("a shot in an unblocked place gets nothing (older plans keep their prompts)", () => {
    const q = plan([...GOOD, { id: "s5", locationId: "l2", characterIds: ["c1"], spec: {} }]);
    expect(resolveSpec(q, q.shots[4]!).blocking).toBeUndefined();
    expect(blockingFor(q, { locationId: "l2" })).toBeUndefined();
  });
  it("two scenes in one place pick their own map", () => {
    const later: Blocking = { ...MAP, scene: 3, positions: [{ id: "c1", where: "by the door, leaving" }] };
    expect(blockingFor({ blocking: [{ ...MAP, scene: 1 }, later] }, { locationId: "l1", scene: 3 })).toBe(later);
  });
});
