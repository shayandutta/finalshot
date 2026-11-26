/**
 * Gap #17: fantasy / VFX beats. A planned impossible element is stated plainly to Kling / Seedance, an element that
 * appears during the shot is left out of the keyframe (the first instant is before it happens), and the realism and
 * set-continuity checks treat planned elements as planned, never as defects. Fictional people, fixtures, $0.
 */
import { describe, expect, it } from "vitest";
import type { Blocking } from "./blocking";
import { compileGeminiKeyframePrompt, compileKeyframePrompt, compileVeoPrompt, compileVideoPrompt } from "./compilePrompt";
import { compileKlingPrompt, compileSeedancePrompt } from "./modelPrompts";
import { crowdProblems, plannedCrowdReading, plannedTrafficReading, trafficProblems, type CrowdReading, type TrafficReading } from "./realismCheck";
import { setContinuityItems, type SetShot } from "./setContinuity";
import { resolveSpec } from "./shotSpec";
import { ShotListSchema, type ShotList } from "./shotList";
import { surrealAppears, surrealInFrame, surrealLine, surrealMotion, surrealPlain, type Surreal } from "./world";

const whale: Surreal = { element: "a humpback whale", behaviour: "floats slowly in the sky above her", scale: "huge, 30x her height" };
const wings: Surreal = { element: "white feathered wings", behaviour: "sprout from her back and unfold" };
const person = { id: "c1", name: "Mira", description: "Mira, a fictional person", appearance: { face: "oval face", hair: "short dark hair", build: "average", outfit: "a green coat", footwear: "white trainers", accessories: [] } };
const plan = (surreal: Surreal[]): ShotList => ShotListSchema.parse({
  title: "Fixtures", characters: [person], subjects: [],
  locations: [{ id: "l1", name: "Dorm rooftop", description: "a dorm rooftop over a city at dusk, water tanks", interior: false, light: "blue dusk, city lights below" }],
  shots: [{ id: "s1", order: 1, characterIds: ["c1"], subjectIds: [], locationId: "l1", firstFrame: "Mira stands at the rooftop's edge", action: "Mira spreads her arms", camera: "medium", angle: "eye_level", facing: "side", cameraMove: "static", weight: 2, durationSec: 5, motion: "live", spec: { surreal } }],
  specVersion: 2,
});
const specOf = (s: Surreal[]) => { const l = plan(s); return resolveSpec(l, l.shots[0]!); };

describe("an impossible element there from the first frame vs one that happens during the shot", () => {
  it("reads the behaviour's verbs", () => {
    expect(surrealAppears(whale)).toBe(false);
    expect(surrealAppears(wings)).toBe(true);
    for (const b of ["appears in the wall", "turns into a paper bird", "grows out of the floor", "bursts out of the box", "materialises above the table", "becomes an ocean"]) expect(surrealAppears({ behaviour: b })).toBe(true);
    for (const b of ["floats above the street", "hangs in the sky", "drifts past the window", "grows larger and larger"]) expect(surrealAppears({ behaviour: b })).toBe(false);
    expect(surrealInFrame([whale, wings])).toEqual([whale]);
  });
  it("the keyframe draws only what is already there (the moment before the wings)", () => {
    const both = specOf([whale, wings]);
    for (const p of [compileKeyframePrompt(both), compileGeminiKeyframePrompt(both)]) {
      expect(p).toContain(surrealLine(whale));
      expect(p).not.toContain("wings");
    }
  });
  it("Wan and Veo video prompts are unchanged (both elements, surrealMotion)", () => {
    const both = specOf([whale, wings]);
    for (const p of [compileVideoPrompt(both), compileVeoPrompt(both)]) {
      expect(p).toContain(surrealMotion(whale).slice(0, 60));
      expect(p).toContain(surrealMotion(wings).slice(0, 60));
    }
  });
});

describe("Kling / Seedance state the impossible thing plainly, right after the action", () => {
  it("as a subject with its movement, or as the shot's event", () => {
    expect(surrealPlain(whale)).toBe("A humpback whale floats slowly in the sky above her, huge, 30x her height; it is real and solid, casting a shadow and lit by the scene's own light");
    expect(surrealPlain(wings)).toBe("Then, impossibly, white feathered wings sprout from her back and unfold: it happens for real in front of the camera, real and solid, casting a shadow and lit by the scene's own light");
  });
  it("Kling: action, then the impossible element, then background and camera; no planner-speak", () => {
    const k = compileKlingPrompt(specOf([whale, wings])).prompt;
    const a = k.indexOf("Mira spreads her arms"), w = k.indexOf("A humpback whale floats"), t = k.indexOf("Then, impossibly, white feathered wings"), cam = k.indexOf("Static camera");
    expect(a).toBeGreaterThanOrEqual(0);
    expect(w).toBeGreaterThan(a);
    expect(t).toBeGreaterThan(w);
    expect(cam).toBeGreaterThan(t);
    expect(k).not.toMatch(/surreal element/i);
  });
  it("Seedance: the same, subject and action first", () => {
    const s = compileSeedancePrompt(specOf([wings]), { audio: true });
    expect(s.indexOf("Then, impossibly, white feathered wings")).toBeGreaterThan(s.indexOf("Mira spreads her arms"));
    expect(s.indexOf("Then, impossibly")).toBeLessThan(s.indexOf("Locked-off camera"));
    expect(s).not.toMatch(/surreal element/i);
  });
  it("a grounded shot gets no impossible line", () => {
    expect(compileKlingPrompt(specOf([])).prompt).not.toMatch(/impossibly|real and solid/);
  });
});

describe("realism reads: a planned impossible element is planned, not a defect", () => {
  const crowd: CrowdReading = { people: 3, mergedBodies: 0, extraLimbs: 0, smearedFaces: 0, clones: 1, intersecting: 0 };
  it("she splits into copies: the clones are forgiven, nothing else", () => {
    const copies = [{ element: "two copies of Mira", behaviour: "step out of her, identical copies" }];
    const r = plannedCrowdReading({ ...crowd, mergedBodies: 1 }, copies);
    expect(crowdProblems(r.reading).join(" ")).not.toMatch(/same person appears/);
    expect(crowdProblems(r.reading).join(" ")).toMatch(/merged bod/);
    expect(r.planned[0]).toMatch(/^clones 1: planned surreal element \(two copies of Mira/);
  });
  it("wings are not extra limbs only when wings are planned; a ghost may pass through a wall", () => {
    expect(crowdProblems(plannedCrowdReading({ ...crowd, clones: 0, extraLimbs: 1 }, [wings]).reading)).toEqual([]);
    expect(crowdProblems(plannedCrowdReading({ ...crowd, clones: 0, extraLimbs: 1 }, [whale]).reading)).toHaveLength(1);
    expect(crowdProblems(plannedCrowdReading({ ...crowd, clones: 0, intersecting: 1 }, [{ element: "a pale ghost", behaviour: "walks through the closed door" }]).reading)).toEqual([]);
    expect(plannedCrowdReading(crowd, []).planned).toEqual([]);
  });
  it("a flying bus is not traffic; real cars on the road still are", () => {
    const pack = { name: "Old town", traffic: { side: undefined, vehicles: ["bicycles"] }, negatives: [] } as never;
    const r: TrafficReading = { roadVisible: true, movingVehicles: 1, drivingSide: "unclear", vehicles: ["a red double-decker bus in the air"] };
    const bus = [{ element: "a red double-decker bus", behaviour: "flies slowly over the roofs" }];
    const p = plannedTrafficReading(r, bus);
    expect(trafficProblems(p.reading, pack)).toEqual([]);
    expect(p.planned).toEqual([`vehicle "a red double-decker bus in the air": planned surreal element`]);
    const mixed = plannedTrafficReading({ ...r, movingVehicles: 2, vehicles: [...r.vehicles, "a white car"] }, bus);
    expect(trafficProblems(mixed.reading, pack).join(" ")).toMatch(/has no road traffic/);
    expect(trafficProblems(plannedTrafficReading(r, [whale]).reading, pack).join(" ")).toMatch(/has no road traffic/);
  });
});

describe("set continuity: a planned impossible change is not a broken set", () => {
  const shop: Blocking = { locationId: "shop", positions: [{ id: "mira", where: "behind the counter" }], eyeLines: [], props: [{ name: "the boxed HUSBAND", where: "on the counter" }, { name: "a brass bell", where: "by the till" }], signage: [] };
  const before: SetShot = { shotId: "s1", locationId: "shop", interior: true, time: "morning", setDressing: "lived-in" };
  it("the prop the element acts on is not asked about; the other props still are", () => {
    const now: SetShot = { ...before, shotId: "s2", surreal: ["the boxed HUSBAND: sprouts wings and flutters off the counter"] };
    const items = setContinuityItems(now, [before], shop);
    expect(items.map((i) => i.label).join(" | ")).not.toMatch(/HUSBAND/);
    expect(items.map((i) => i.label).join(" | ")).toMatch(/brass bell/);
  });
  it("a new element that glows changes the light on purpose; a new element changes the dressing on purpose", () => {
    const glow: SetShot = { ...before, shotId: "s2", surreal: ["a swarm of paper lanterns: glow and drift up through the room"] };
    const kinds = setContinuityItems(glow, [before], shop).map((i) => i.kind);
    expect(kinds).not.toContain("light");
    expect(kinds).not.toContain("dressing");
    // the same element already in the earlier shot: the room is compared as usual
    const kept = setContinuityItems(glow, [{ ...before, surreal: glow.surreal }], shop).map((i) => i.kind);
    expect(kept).toContain("light");
    expect(kept).toContain("dressing");
  });
});
