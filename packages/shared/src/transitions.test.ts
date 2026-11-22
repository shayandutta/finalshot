import { describe, expect, it } from "vitest";
import { ShotListSchema } from "./shotList";
import { checkTransitions, resolveSpec } from "./shotSpec";
import { compileKeyframePrompt, compileVideoPrompt } from "./compilePrompt";

/** Part 3: transitionOut planning (constructed two-world fixture: a dancer's raised arm -> a tree branch). */
const plan = (a: Record<string, unknown>, b: Record<string, unknown> = {}, bLoc = "l2") => ShotListSchema.parse({
  title: "Two worlds", characters: [], subjects: [],
  locations: [{ id: "l1", name: "Dance Studio", description: "A wooden-floored studio.", interior: true }, { id: "l2", name: "Hillside", description: "A grassy hill with a lone tree." }],
  shots: [
    { id: "sh1", order: 1, characterIds: [], locationId: "l1", camera: "wide", firstFrame: "A dancer's silhouette.", action: "She raises one arm.", spec: { size: "wide", third: "left", actionEnd: "one arm raised in a curve against the window", ...a } },
    { id: "sh2", order: 2, characterIds: [], locationId: bLoc, camera: "wide", firstFrame: "A lone tree's curved branch.", action: "The branch sways.", spec: { size: "wide", third: "left", ...b } },
  ],
});

describe("Part 3: transitionOut", () => {
  it("match cut: needs an end pose, another place, the same size and third; B's keyframe copies A's end pose", () => {
    expect(checkTransitions(plan({ transitionOut: "match_cut" }))).toEqual([]);
    expect(checkTransitions(plan({ transitionOut: "match_cut" }, {}, "l1"))).toEqual([expect.stringMatching(/same place/)]);
    expect(checkTransitions(plan({ transitionOut: "match_cut" }, { third: "right" }))).toEqual([expect.stringMatching(/same size and in the same third/)]);
    const l = plan({ transitionOut: "match_cut" });
    const b = resolveSpec(l, l.shots[1]!);
    expect([b.transitionIn, b.handover]).toEqual(["match_cut", "one arm raised in a curve against the window"]);
    expect(compileKeyframePrompt(b)).toContain("Match cut: the same pose, outline and position in the frame as the previous shot's last instant (one arm raised in a curve against the window), here in this new place");
  });
  it("push-through: A pushes in until the object fills the frame; B opens on it", () => {
    expect(checkTransitions(plan({ transitionOut: "push_through" }))).toEqual([expect.stringMatching(/"spec.move": "push_in"/)]);
    const l = plan({ transitionOut: "push_through", move: "push_in", actionEnd: "the dark pupil of her eye" });
    expect(checkTransitions(l)).toEqual([]);
    const a = resolveSpec(l, l.shots[0]!), b = resolveSpec(l, l.shots[1]!);
    expect(compileVideoPrompt(a)).toContain("The camera keeps pushing forward until the dark pupil of her eye fills the whole frame");
    expect(compileVideoPrompt(b)).toContain("The shot begins pulled back out of a lone tree's curved branch");
    expect(compileKeyframePrompt(b)).toContain("The frame opens very close on the same kind of thing the previous shot pushed into (the dark pupil of her eye)");
  });
  it("whip pan / object wipe / morph are editor (or bridge) transitions: only a next shot is needed", () => {
    for (const t of ["whip_pan", "object_wipe", "morph"]) expect(checkTransitions(plan({ transitionOut: t }))).toEqual([]);
    const last = ShotListSchema.parse({ ...plan({}), shots: [plan({})["shots"][0]!, { ...plan({})["shots"][1]!, spec: { transitionOut: "whip_pan" } }] });
    expect(checkTransitions(last)).toEqual([expect.stringMatching(/last shot/)]);
    const l = plan({ transitionOut: "object_wipe" });
    expect(resolveSpec(l, l.shots[0]!)).toMatchObject({ transitionOut: "object_wipe", wipe: "page" });
  });
});
