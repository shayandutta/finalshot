/**
 * Gap #15: the image check of the 180-degree line: what a blocked keyframe should show, and what a judge reply means.
 * The plan is the blocking test's one-set comedy (a customer, a deadpan clerk). $0, no model call.
 */
import { describe, expect, it } from "vitest";
import type { Blocking } from "./blocking";
import { ShotListSchema, type ShotList } from "./shotList";
import { checkSceneAxisReply, sceneAxisExpectations, sceneAxisProblems, type SceneAxisReply } from "./sceneAxis";

const person = (id: string, name: string, outfit: string) => ({ id, name, description: `${name}, fictional`, appearance: { face: "oval face", hair: "dark bob", build: "slim", outfit, footwear: "loafers", accessories: [] } });
const MAP: Blocking = {
  locationId: "l1",
  positions: [{ id: "c1", where: "at the counter's front" }, { id: "c2", where: "behind the counter" }],
  eyeLines: [{ from: "c1", to: "c2" }, { from: "c2", to: "c1" }], props: [], signage: [], coverage: true,
};
type S = Partial<ShotList["shots"][number]> & { id: string };
const sh = (i: number, s: S) => ({ order: i + 1, characterIds: ["c1", "c2"], subjectIds: [], locationId: "l1", firstFrame: `frame ${s.id}`, action: "she pushes the box across", camera: "medium" as const, angle: "eye_level" as const, facing: "side" as const, cameraMove: "static" as const, weight: 2, durationSec: 4, motion: "live" as const, ...s });
const SHOTS: S[] = [
  { id: "s1", camera: "wide", spec: { coverage: "master", size: "wide" } },
  { id: "s2", characterIds: ["c1"], spec: { coverage: "medium", size: "medium", facing: "right" } },
  { id: "s3", characterIds: ["c2"], camera: "close", spec: { coverage: "reaction", size: "close" } },
  { id: "s4", characterIds: [], firstFrame: "the box on the counter", spec: { coverage: "insert", size: "extreme_close" } },
];
const plan = (shots: S[] = SHOTS, blocking: Blocking[] | null = [MAP]): ShotList => ShotListSchema.parse({
  title: "Return Policy", characters: [person("c1", "Mona", "mustard coat"), person("c2", "The Clerk", "grey cardigan")], subjects: [],
  locations: [{ id: "l1", name: "Pastel returns shop", description: "a pastel shop", interior: true }],
  shots: shots.map((s, i) => sh(i, s)), ...(blocking ? { blocking } : {}), specVersion: 2,
});
const reply = (people: SceneAxisReply["people"]): SceneAxisReply => ({ note: "a shop counter", people });

describe("sceneAxisExpectations", () => {
  it("a single keeps its planned side; the eye-line partner gets the other side; the master expects both", () => {
    expect(sceneAxisExpectations(plan(), "s2")).toEqual([{ id: "P1", characterId: "c1", name: "Mona", label: "Mona (dark bob, mustard coat)", expected: "right", source: "shot" }]);
    expect(sceneAxisExpectations(plan(), "s3")).toMatchObject([{ characterId: "c2", expected: "left", source: "scene" }]);
    expect(sceneAxisExpectations(plan(), "s1").map((p) => [p.id, p.characterId, p.expected])).toEqual([["P1", "c1", "right"], ["P2", "c2", "left"]]);
  });
  it("nothing to check: an insert, an unblocked plan, an unknown shot, a scene with no screen side", () => {
    expect(sceneAxisExpectations(plan(), "s4")).toEqual([]);
    expect(sceneAxisExpectations(plan(SHOTS, null), "s2")).toEqual([]);
    expect(sceneAxisExpectations(plan(), "nope")).toEqual([]);
    const noSides = SHOTS.map((s) => (s.id === "s2" ? { ...s, spec: { coverage: "medium" as const, size: "medium" as const } } : s));
    expect(sceneAxisExpectations(plan(noSides), "s1").every((p) => p.source === "scene")).toBe(true);
  });
});

describe("sceneAxisProblems (code decides; the judge is blind)", () => {
  const master = sceneAxisExpectations(plan(), "s1");
  const single = sceneAxisExpectations(plan(), "s2");
  it("the line kept: no problem", () => {
    expect(sceneAxisProblems(master, reply([{ id: "P1", visible: "yes", side: "left", facing: "screen-right" }, { id: "P2", visible: "yes", side: "right", facing: "screen-left" }]))).toEqual([]);
  });
  it("a person facing the other screen side = a crossed line, one soft problem with a redraw hint", () => {
    const p = sceneAxisProblems(single, reply([{ id: "P1", visible: "yes", side: "centre", facing: "screen-left" }]));
    expect(p).toEqual(["screen direction doesn't match the plan: Mona faces screen-left, but in this scene they face screen-right (the camera crossed the 180-degree line): redraw from the same side of the line as the scene's other shots, Mona facing screen-right"]);
  });
  it("two people on swapped sides of the frame (facing unclear) = a crossed line", () => {
    const p = sceneAxisProblems(master, reply([{ id: "P1", visible: "yes", side: "right", facing: "unclear" }, { id: "P2", visible: "yes", side: "left", facing: "camera" }]));
    expect(p).toHaveLength(1);
    expect(p[0]).toMatch(/^screen direction doesn't match the plan: Mona stands on the frame's right and The Clerk on the left, swapped/);
  });
  it("unclear, not visible, facing the camera or away: nothing reported", () => {
    expect(sceneAxisProblems(single, reply([{ id: "P1", visible: "unclear", side: "left", facing: "screen-left" }]))).toEqual([]);
    expect(sceneAxisProblems(single, reply([{ id: "P1", visible: "yes", side: "left", facing: "camera" }]))).toEqual([]);
    expect(sceneAxisProblems(master, reply([{ id: "P1", visible: "no", side: "unclear", facing: "unclear" }, { id: "P2", visible: "yes", side: "left", facing: "away" }]))).toEqual([]);
  });
  it("the repair check asks for every person", () => {
    expect(checkSceneAxisReply(reply([{ id: "P1", visible: "yes", side: "left", facing: "screen-right" }]), master)).toEqual(['"people" is missing "P2": answer every person']);
  });
});
