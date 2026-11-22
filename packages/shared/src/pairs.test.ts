import { describe, expect, it } from "vitest";
import { checkAnimalContact, checkPairs, pairsOf } from "./shotList";

/** Desert Sunset (2026-11-22, its saved plan): rider c1 + camel s1 "carrying the rider". */
const shot = (id: string, camera: string, characterIds: string[], subjectIds: string[], action: string, order: number) =>
  ({ id, camera, characterIds, subjectIds, action, order, locationId: "l1" });
const desert = {
  characters: [{ id: "c1", name: "Rider", description: "A solitary traveler traversing the dunes." }],
  subjects: [{ id: "s1", kind: "animal" as const, name: "Camel", description: "A sturdy single-humped camel carrying the rider." }],
  shots: [
    shot("sh1", "wide", ["c1"], ["s1"], "The rider and camel stand still on the distant ridge against the fading light.", 1),
    shot("sh3", "close", [], ["s1"], "The camel's padded feet sink deep into the shifting sand with every heavy, deliberate step.", 3),
    shot("sh5", "medium", ["c1"], ["s1"], "The camel paces forward rhythmically while carrying the rider across the dune.", 5),
    shot("sh6", "wide", [], [], "The fiery sun dips lower, finally touching the horizon line in a burst of twilight light.", 6),
  ],
};

describe("pair lock: a rider stays on the animal (Desert Sunset item 5)", () => {
  it("the pair is read from the subject's description when the planner did not set carries", () => {
    expect(pairsOf(desert as never)).toEqual([{ subjectId: "s1", characterId: "c1" }]);
  });
  it("Desert Sunset's real plan passes: both together; a close detail of the camel and an empty landscape are fine", () => {
    expect(checkPairs(desert as never)).toEqual([]);
  });
  it("a wide/medium shot with the camel but not the rider (or the reverse) is an error, unless the action separates them", () => {
    const lost = { ...desert, shots: [shot("sh8", "wide", [], ["s1"], "The camel walks along the ridge line.", 8), shot("sh9", "medium", ["c1"], [], "The rider looks ahead.", 9)] };
    const errs = checkPairs(lost as never);
    expect(errs).toHaveLength(2);
    expect(errs[0]).toMatch(/shot sh8 shows Camel \(s1\) without Rider \(c1\)/);
    const off = { ...desert, shots: [shot("sh8", "wide", ["c1"], [], "The rider dismounts and walks to the well.", 8)] };
    expect(checkPairs(off as never)).toEqual([]);
  });
  it("an explicit carries list wins over the description", () => {
    const p = { ...desert, subjects: [{ ...desert.subjects[0]!, description: "A camel.", carries: ["c1"] }] };
    expect(pairsOf(p as never)).toEqual([{ subjectId: "s1", characterId: "c1" }]);
  });
});

describe("no close human-animal contact the video model can't hold (item 6)", () => {
  it("a person walking beside / touching / leading an animal they are not riding -> repair", () => {
    const p = { characters: desert.characters, subjects: [{ id: "s1", kind: "animal", name: "Camel", description: "A camel." }],
      shots: [shot("sh5", "medium", ["c1"], ["s1"], "The rider walks beside the camel, one hand on its neck.", 5)] };
    const errs = checkAnimalContact(p as never);
    expect(errs).toHaveLength(1);
    expect(errs[0]).toMatch(/shot sh5 .*Rider.*Camel.*on the animal, the animal alone, or a clear gap/);
  });
  it("riding is fine; an animal alone is fine; a clear gap is fine", () => {
    expect(checkAnimalContact(desert as never)).toEqual([]);
    const gap = { characters: desert.characters, subjects: [{ id: "s1", kind: "animal", name: "Dog", description: "A dog." }],
      shots: [shot("sh2", "wide", ["c1"], ["s1"], "The rider waits on the porch while the dog sleeps far off in the yard.", 2)] };
    expect(checkAnimalContact(gap as never)).toEqual([]);
  });
});
