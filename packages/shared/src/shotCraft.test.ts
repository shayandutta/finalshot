import { describe, expect, it } from "vitest";
import { assignDurations, calmWideShotRange, checkShotList, ShotListSchema, type ShotList } from "./shotList";
import { imageSizeFor, sizeFor, videoSizeFor } from "./agent";
import { checkComposition, inState, mergeUserEdits, objectStateIn, resolveSpec, splitStartAndChange, stateConflict, withUserEdit } from "./shotSpec";
import { compileKeyframePrompt, compileVideoPrompt, environmentMotions } from "./compilePrompt";

/**
 * Part 2 shot craft. Red Umbrella is CONSTRUCTED from the owner's description of the 2026-11-23 test (a man holding a
 * closed umbrella who opens it; the umbrella's reference showed it open; the keyframe drew two umbrellas); the film's
 * own plan JSON is not in this worktree.
 */
const umbrella = (over: Partial<ShotList["shots"][number]> = {}): ShotList => ShotListSchema.parse({
  title: "Red Umbrella",
  characters: [{ id: "c1", name: "Man", description: "A man in his thirties.",
    appearance: { face: "short beard", hair: "short dark hair", build: "average", outfit: "a grey wool coat over a white shirt", footwear: "black shoes" } }],
  subjects: [{ id: "s1", kind: "object", name: "Red Umbrella", description: "A large open red umbrella with a curved wooden handle." }],
  locations: [{ id: "l1", name: "City Street", description: "A wet cobbled city street at night.", interior: false, light: "Night, sodium street lamps, wet reflections." },
    { id: "l2", name: "Apartment", description: "A small apartment living room.", interior: true, light: "Evening, warm table lamps." }],
  shots: [{ id: "sh1", order: 1, characterIds: ["c1"], subjectIds: ["s1"], locationId: "l1", camera: "wide",
    firstFrame: "Wide shot; the man stands on the wet street holding a closed red umbrella at his side.",
    action: "He opens the umbrella over his head.",
    scriptText: "A man stands in the rain holding a closed red umbrella. He opens it and looks up.", ...over }],
});

describe("Part 2 item 4: the keyframe is the action's START", () => {
  it("splits the script into the first instant and the change", () => {
    expect(splitStartAndChange("A man stands in the rain holding a closed red umbrella. He opens it and looks up.")).toEqual({ start: "A man stands in the rain holding a closed red umbrella.", later: "He opens it and looks up." });
    expect(splitStartAndChange("She waits by the door, then turns away.")).toEqual({ start: "She waits by the door", later: "then turns away." });
    expect(splitStartAndChange("A woman walks along the beach.")).toEqual({ start: "A woman walks along the beach." }); // one sentence stays whole
  });
  it("Red Umbrella: the keyframe never gets 'He opens it'; the Wan prompt carries it", () => {
    const l = umbrella();
    const spec = resolveSpec(l, l.shots[0]!);
    const kf = compileKeyframePrompt(spec);
    expect(kf).toContain("The opening moment of the script for this shot, word for word: A man stands in the rain holding a closed red umbrella");
    expect(kf).not.toMatch(/opens it/);
    const video = compileVideoPrompt(spec, { action: "He lifts his gaze to the sky." });
    expect(video).toContain("Then: He opens it and looks up.");
  });
});

describe("Part 2 item 4: an object whose start state differs from its reference is described in words", () => {
  it("reads object states next to the noun only", () => {
    expect(objectStateIn("holding a closed red umbrella at his side", "Red Umbrella")).toBe("closed");
    expect(objectStateIn("A large open red umbrella with a curved handle", "Red Umbrella")).toBe("open");
    expect(objectStateIn("the umbrella is open above her", "Umbrella")).toBe("open");
    expect(objectStateIn("He opens the umbrella.", "Umbrella")).toBeUndefined(); // the change is not a state
    expect(objectStateIn("An open field; she carries an umbrella far from the gate", "Umbrella")).toBeUndefined(); // "open" too far away
    expect(objectStateIn("an unlit brass lantern", "Brass Lantern")).toBe("unlit");
  });
  it("conflict -> the shot's prompt describes it closed; the same state -> no conflict", () => {
    expect(stateConflict("A large open red umbrella.", "holding a closed red umbrella", "Red Umbrella")).toEqual({ start: "closed", reference: "open" });
    expect(stateConflict("A large open red umbrella.", "holding the open red umbrella", "Red Umbrella")).toBeUndefined();
    expect(inState("A large open red umbrella with a curved wooden handle.", "Red Umbrella", { start: "closed", reference: "open" })).toBe("A large closed red umbrella with a curved wooden handle.");
    const l = umbrella();
    const spec = resolveSpec(l, l.shots[0]!);
    expect(spec.objectStates).toEqual([{ id: "s1", name: "Red Umbrella", start: "closed", reference: "open" }]);
    expect(compileKeyframePrompt(spec)).toContain("In the frame: Red Umbrella, closed at this instant: A large closed red umbrella with a curved wooden handle");
    const same = umbrella({ firstFrame: "Wide shot; the man holds the open red umbrella over his head.", scriptText: undefined, action: "He walks on." });
    expect(resolveSpec(same, same.shots[0]!).objectStates).toBeUndefined();
  });
});

describe("Part 2 items 3, 6, 7, 8", () => {
  it("small in the frame: the plan's flag or the user's words -> at most 20% of the frame's height", () => {
    const l = umbrella({ framingText: "small in the frame" });
    const spec = resolveSpec(l, l.shots[0]!);
    expect(spec.subjectMaxPct).toBe(20);
    expect(compileKeyframePrompt(spec)).toContain("small in the frame: at most one fifth of the frame's height");
    const big = umbrella({ camera: "medium", scriptText: undefined, firstFrame: "Medium shot of the man holding a closed red umbrella." });
    expect(resolveSpec(big, big.shots[0]!).subjectMaxPct).toBeUndefined();
  });
  it("an interior is dressed and lived-in, unless the plan asks for an empty room", () => {
    const inside = umbrella({ locationId: "l2", scriptText: undefined, firstFrame: "Medium shot; the man sits on the sofa holding a closed red umbrella." });
    const spec = resolveSpec(inside, inside.shots[0]!);
    expect(spec.setDressing).toMatch(/practical lamps switched on/);
    expect(compileKeyframePrompt(spec)).toContain("Set dressing: lived-in and fully furnished");
    const own = umbrella({ locationId: "l2", scriptText: undefined, spec: { setDressing: "a green reading lamp switched on, a stack of books" } });
    expect(resolveSpec(own, own.shots[0]!).setDressing).toBe("a green reading lamp switched on, a stack of books");
    const empty = { ...inside, locations: inside.locations.map((x) => (x.id === "l2" ? { ...x, description: "An empty, derelict room with peeling walls." } : x)) };
    expect(resolveSpec(empty, empty.shots[0]!).setDressing).toBeUndefined();
  });
  it("the hero close-up (calm wide: its one close-up): 85 mm, shallow depth of field, motivated light", () => {
    const l = { ...umbrella({ camera: "close", scriptText: undefined, firstFrame: "Close-up of the man's face, the closed umbrella on his shoulder." }), style: "calm_wide" as const };
    const spec = resolveSpec(l, l.shots[0]!);
    expect([spec.hero, spec.lensMm]).toEqual([true, 85]);
    expect(compileKeyframePrompt(spec)).toContain("Hero close-up: an 85mm portrait-lens look, very shallow depth of field");
    expect(compileKeyframePrompt(spec)).toContain("the light motivated by the scene's own light (Night, sodium street lamps, wet reflections)");
    const wide = umbrella();
    expect(resolveSpec(wide, wide.shots[0]!).hero).toBeUndefined();
  });
  it("every Wan prompt carries 1-2 concrete environment motions from the place and light", () => {
    const l = umbrella();
    expect(environmentMotions(resolveSpec(l, l.shots[0]!))).toEqual(["people and cars pass close to the lens, blurred"]);
    expect(environmentMotions({ place: { id: "x", name: "Sea Cliff", description: "A high cliff over the sea, misty", interior: false }, people: 1 })).toEqual(["waves roll in and break into white foam", "mist drifts low across the ground"]);
    expect(environmentMotions({ place: { id: "x", name: "Hall", description: "A plain hall", interior: true }, people: 0 })).toHaveLength(1);
    expect(compileVideoPrompt(resolveSpec(l, l.shots[0]!))).toContain("Around them: people and cars pass close to the lens, blurred.");
  });
});

describe("Part 2 item 2: the same framing across places = a motif, not a copied layout", () => {
  const two = (b: Record<string, unknown> = {}, a: Record<string, unknown> = {}) => ShotListSchema.parse({
    title: "Motif", characters: [], subjects: [],
    locations: [{ id: "l1", name: "Beach", description: "A beach." }, { id: "l2", name: "Field", description: "A field." }],
    shots: [
      { id: "sh1", order: 1, characterIds: [], locationId: "l1", camera: "wide", firstFrame: "A lone tree on the beach.", action: "Waves roll in.", spec: { size: "wide", third: "left", facing: "right", ...a } },
      { id: "sh2", order: 2, characterIds: [], locationId: "l2", camera: "wide", firstFrame: "A lone tree in the field.", action: "Grass sways.", spec: { size: "wide", third: "left", facing: "right", ...b } },
    ],
  });
  it("an identical layout in a new place -> vary the horizon / third / leading lines", () => {
    expect(checkComposition(two())).toEqual([expect.stringMatching(/repeat the same layout in a new place.*spec\.horizon/)]);
    expect(checkComposition(two({ horizon: "low" }))).toEqual([]);
    expect(checkComposition(two({}, { transitionOut: "match_cut" }))).toEqual([]); // a planned match cut repeats on purpose
    expect(checkComposition(two({ userFields: ["third"] }))).toEqual([]); // locked on the card
  });
  it("the horizon and leading lines compile into the composition line", () => {
    const l = two({ horizon: "high", leadingLines: "the furrows of the field" });
    expect(compileKeyframePrompt(resolveSpec(l, l.shots[1]!))).toContain("the horizon high in the frame, mostly ground below; the furrows of the field leading the eye to the centre of interest");
  });
});

describe("edit lock: what the user edits on the card wins", () => {
  it("a user-edited field wins over the script and is marked 'user'", () => {
    const l = umbrella({ scriptText: "A man stands small in the frame holding a closed red umbrella.", spec: { size: "medium", userFields: ["size"] } });
    const spec = resolveSpec(l, l.shots[0]!);
    expect([spec.size, spec.sources.size]).toEqual(["medium", "user"]);
    const notLocked = umbrella({ scriptText: "A man stands small in the frame holding a closed red umbrella.", spec: { size: "medium" } });
    expect(resolveSpec(notLocked, notLocked.shots[0]!).sources.size).toBe("script");
  });
});

describe("edit lock: card edits are recorded and survive a re-plan", () => {
  it("withUserEdit records the field; clearing it releases it", () => {
    const a = withUserEdit(undefined, "size", "close");
    expect(a).toEqual({ size: "close", userFields: ["size"] });
    expect(withUserEdit(a, "size", "")).toBeUndefined();
  });
  it("mergeUserEdits keeps the user's fields and lets the re-plan fill the rest", () => {
    const prev = umbrella({ spec: { size: "close", mood: "lonely", userFields: ["size"] } });
    const next = umbrella({ spec: { size: "wide", mood: "hopeful", third: "left" } });
    const merged = mergeUserEdits(prev, next);
    expect(merged.shots[0]!.spec).toEqual({ size: "close", mood: "hopeful", third: "left", userFields: ["size"] });
    expect(mergeUserEdits(undefined, next)).toBe(next);
  });
});

describe("Part 2 item 1: pacing in the plan", () => {
  const plan = (n: number, style?: "calm_wide", cut: Record<number, number> = {}) => ShotListSchema.parse({
    title: "Pace", characters: [], subjects: [], locations: [{ id: "l1", name: "Field", description: "A field." }], ...(style ? { style } : {}),
    shots: Array.from({ length: n }, (_, i) => ({ id: `sh${i + 1}`, order: i + 1, characterIds: [], locationId: "l1", camera: "wide", firstFrame: `Frame ${i + 1}.`, action: "Grass sways.", ...(cut[i + 1] ? { spec: { cutSec: cut[i + 1] } } : {}) })),
  });
  it("calm wide: 6-7 shots per 30 s, every hold 4-5 s, summing to the film", () => {
    expect(calmWideShotRange(30, 5)).toEqual({ min: 6, max: 7 });
    for (const n of [6, 7]) {
      const d = assignDurations(plan(n, "calm_wide"), 30, 5).shots.map((s) => s.durationSec);
      expect(d.every((x) => x >= 4 && x <= 5)).toBe(true);
      expect(d.reduce((a, b) => a + b, 0)).toBe(30);
    }
  });
  it("acceleration: flash shots (cutSec) get a longer clip to cut from and count only their cutSec", () => {
    const d = assignDurations(plan(6, undefined, { 4: 1, 5: 0.5, 6: 0.5 }), 15, 5).shots.map((s) => s.durationSec);
    expect(d.slice(3)).toEqual([3, 3, 3]); // clips of 3 s (the shortest Wan clip worth making), cut to 1 / 0.5 / 0.5 s
    expect(d.slice(0, 3).reduce((a, b) => a + b, 0)).toBe(13); // 15 - 2 s of flashes
  });
});

describe("Part 2 item 9: structure options and 4:3", () => {
  it("a cold open must flash a LATER shot", () => {
    const l = umbrella();
    const two = { ...l, shots: [...l.shots, { ...l.shots[0]!, id: "sh2", order: 2, camera: "close" as const }] };
    expect(checkShotList({ ...two, coldOpen: { shotId: "sh2" } }).filter((e) => /coldOpen/.test(e))).toEqual([]);
    expect(checkShotList({ ...two, coldOpen: { shotId: "sh1" } }).filter((e) => /coldOpen/.test(e))).toEqual([expect.stringMatching(/already the first shot/)]);
  });
  it("4:3 has keyframe, video and film sizes", () => {
    expect([imageSizeFor("4:3"), videoSizeFor("4:3", "modal:wan"), sizeFor("4:3")]).toEqual([{ width: 1024, height: 768 }, { width: 960, height: 720 }, { width: 640, height: 480 }]);
  });
});
