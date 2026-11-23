import { describe, expect, it } from "vitest";
import { ShotListSchema } from "./shotList";
import { checkComposition, checkTransitions, resolveSpec } from "./shotSpec";
import { compileKeyframePrompt, compileVideoPrompt } from "./compilePrompt";

/**
 * Portal film (Shayan 2026-11-23): a recurring door in different worlds; a world swap keeps the door and the woman
 * exactly in place while only the world changes. Constructed fixture (fictional person, no real media).
 */
const looks = { face: "oval face, dark eyes", hair: "short black bob", build: "slim", outfit: "a long mustard coat", footwear: "brown boots" };
export const portal = (a: Record<string, unknown> = {}, b: Record<string, unknown> = {}, opts: { bLoc?: string; bChars?: string[]; bSubjects?: string[] } = {}) => ShotListSchema.parse({
  title: "Doors", characters: [{ id: "c1", name: "Mira", description: "A woman in her thirties.", appearance: looks }],
  subjects: [{ id: "s1", name: "the blue door", description: "a freestanding weathered blue wooden door in its frame", kind: "object" }],
  locations: [{ id: "l1", name: "Salt Flat", description: "A white salt flat under a pale sky." }, { id: "l2", name: "Snow Forest", description: "A snowy pine forest at dusk." }],
  shots: [
    { id: "sh1", order: 1, characterIds: ["c1"], subjectIds: ["s1"], locationId: "l1", camera: "wide", firstFrame: "Mira stands beside the blue door, one hand on its handle.", action: "She stands still.", spec: { size: "medium_wide", third: "left", facing: "right", move: "static", ...a } },
    { id: "sh2", order: 2, characterIds: opts.bChars ?? ["c1"], subjectIds: opts.bSubjects ?? ["s1"], locationId: opts.bLoc ?? "l2", camera: "close", firstFrame: "Mira beside the blue door in the snow.", action: "Snow begins to fall around her.", spec: { size: "close", third: "right", facing: "left", ...b } },
  ],
});

describe("portal film: world_swap", () => {
  it("B copies A's framing (size, third, facing, height, lens, headroom, angle) and gets the anchor lock", () => {
    const l = portal({ transitionOut: "world_swap", cameraHeight: "knee", lensMm: 35 });
    const a = resolveSpec(l, l.shots[0]!), b = resolveSpec(l, l.shots[1]!);
    expect({ size: b.size, third: b.third, facing: b.facing, cameraHeight: b.cameraHeight, lensMm: b.lensMm, headroom: b.headroom, angle: b.angle })
      .toEqual({ size: a.size, third: a.third, facing: a.facing, cameraHeight: "knee", lensMm: 35, headroom: a.headroom, angle: a.angle });
    expect(b).toMatchObject({ transitionIn: "world_swap", anchorFrom: "sh1", anchorKeep: ["the blue door", "Mira"], handover: "Mira stands beside the blue door, one hand on its handle." });
    // only B's world is its own
    expect(b.place?.name).toBe("Snow Forest");
    expect(a.anchorFrom).toBeUndefined();
  });
  it("a field the user locked on B wins (and the check reports the broken lock)", () => {
    const l = portal({ transitionOut: "world_swap" }, { userFields: ["size"] });
    expect(resolveSpec(l, l.shots[1]!).size).toBe("close");
    expect(checkTransitions(l)).toEqual([expect.stringMatching(/"spec.size" is locked to close/)]);
  });
  it("checks: a shared anchor, another world, A's camera locked off", () => {
    expect(checkTransitions(portal({ transitionOut: "world_swap" }))).toEqual([]);
    expect(checkTransitions(portal({ transitionOut: "world_swap" }, {}, { bChars: [], bSubjects: [] }))).toEqual([expect.stringMatching(/share no anchor/)]);
    expect(checkTransitions(portal({ transitionOut: "world_swap" }, {}, { bLoc: "l1" }))).toEqual([expect.stringMatching(/in the same world/)]);
    expect(checkTransitions(portal({ transitionOut: "world_swap" }, { lightChange: "night has fallen" }, { bLoc: "l1" }))).toEqual([]);
    expect(checkTransitions(portal({ transitionOut: "world_swap", move: "push_in" }))).toEqual([expect.stringMatching(/locked off/)]);
  });
  it("the repeated layout is not a composition error after a world swap", () => {
    const l = portal({ transitionOut: "world_swap" });
    expect(checkComposition(l)).toEqual([]);
  });
  it("prompts: B's keyframe keeps the door and Mira in place; both clips hold the anchor still", () => {
    const l = portal({ transitionOut: "world_swap" });
    const a = resolveSpec(l, l.shots[0]!), b = resolveSpec(l, l.shots[1]!);
    expect(compileKeyframePrompt(b)).toContain("World swap: the blue door and Mira stay exactly as at the previous shot's last instant");
    expect(compileVideoPrompt(a)).toContain("The camera does not move; at the end the blue door and Mira hold still exactly where they are in the frame");
    expect(compileVideoPrompt(b)).toContain("The blue door and Mira start exactly where they are in the first frame");
  });
  it("plans without a world swap are unchanged (no anchor fields)", () => {
    const l = portal();
    const b = resolveSpec(l, l.shots[1]!);
    expect(b.anchorFrom).toBeUndefined();
    expect(b.anchorKeep).toBeUndefined();
    expect(b.size).toBe("close");
  });
});

describe("portal film: graph rules", () => {
  it("a keyframe may take the previous shot's keyframe (anchor lock), at most one", async () => {
    const { checkEdgeTypes } = await import("./nodeTypes");
    expect(checkEdgeTypes("shot_keyframe", "shot_keyframe", ["character_sheet", "location_ref"])).toBeNull();
    expect(checkEdgeTypes("shot_keyframe", "shot_keyframe", ["shot_keyframe"])).toMatch(/at most 1/);
  });
});

describe("portal film: bridges (item 3)", () => {
  it("a world swap asks for a 3 s bridge (2-4 s), a morph 1.5 s; the engine: Veo with PREMIUM_VIDEO=all, else Wan FLF with MORPH_BRIDGES=1, else none", async () => {
    const { bridgeEngine, morphBridges } = await import("./shotSpec");
    expect(morphBridges(portal({ transitionOut: "world_swap" }))).toEqual([{ from: "sh1", to: "sh2", sec: 3, kind: "world_swap" }]);
    expect([bridgeEngine({}), bridgeEngine({ MORPH_BRIDGES: "1" }), bridgeEngine({ PREMIUM_VIDEO: "all" }), bridgeEngine({ PREMIUM_VIDEO: "hero", MORPH_BRIDGES: "1" })]).toEqual([undefined, "wan", "veo", "wan"]);
  });
  it("the world swap bridge prompt: the world transforms around the still door and Mira into B's world", async () => {
    const { bridgePrompt } = await import("./shotSpec");
    const l = portal({ transitionOut: "world_swap" });
    expect(bridgePrompt(l, "sh1", "sh2", "world_swap")).toBe("The world around the blue door and Mira transforms smoothly into Snow Forest: A snowy pine forest at dusk. The blue door and Mira stay still, exactly where they are in the frame. The camera does not move. One continuous shot, no cut. Live-action footage, realistic light.");
  });
});

describe("portal film: turn_reveal (item 4)", () => {
  const turn = { transitionOut: "turn_reveal", actionEnd: "Mira turns around to face the lens side", facing: "away" };
  it("B copies A's framing with the person TURNED (away -> three-quarter), the door unchanged; no bridge", async () => {
    const { morphBridges } = await import("./shotSpec");
    const l = portal({ ...turn, action: "She turns around." });
    const a = resolveSpec(l, l.shots[0]!), b = resolveSpec(l, l.shots[1]!);
    expect([a.facing, b.facing, b.size, b.third]).toEqual(["away", "three_quarter", a.size, a.third]);
    expect(b).toMatchObject({ transitionIn: "turn_reveal", anchorFrom: "sh1", anchorKeep: ["the blue door", "Mira"], handover: "Mira turns around to face the lens side" });
    expect(morphBridges(l)).toEqual([]);
    expect(compileKeyframePrompt(b)).toContain("Turn reveal: Mira has just turned around (Mira turns around to face the lens side), now in three-quarter view, at the same position in the frame and the same size, in the same clothes; the blue door stay exactly as at the previous shot's last instant");
    expect(compileVideoPrompt(a)).toContain("The camera does not move; Mira turns around in place, without stepping away");
  });
  it("checks: A must end with the person turning around, the same person in both", () => {
    expect(checkTransitions(portal(turn))).toEqual([]);
    expect(checkTransitions(portal({ transitionOut: "turn_reveal" }))).toEqual([expect.stringMatching(/ends with the person turning around/)]);
    expect(checkTransitions(portal(turn, {}, { bChars: [] }))).toEqual([expect.stringMatching(/same person turns around in both/)]);
  });
  it("the anchor edit line keeps the door exactly and turns the woman", async () => {
    const { anchorEditLine } = await import("./compilePrompt");
    const l = portal(turn);
    expect(anchorEditLine(1, resolveSpec(l, l.shots[1]!))).toMatch(/^Image 1 is the previous shot's frame: keep the blue door exactly as in Image 1 — same position, size, light direction on it — keep Mira at the same position and size in the same clothes, now turned around, in three-quarter view — and replace everything else with: Snow Forest/);
  });
});
