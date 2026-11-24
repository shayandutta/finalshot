import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { applyScript, parseScript } from "./scriptMode";
import { checkContinuity, ShotListSchema, type ShotList } from "./shotList";
import { checkCalmWide, checkComposition, checkScreenFacing, resolveSpec, WAN_MOVE, CAMERA_PRESETS } from "./shotSpec";
import { compileGeminiKeyframePrompt, compileKeyframePrompt, compileNegative, compileVideoPrompt, lookFor } from "./compilePrompt";

const root = join(__dirname, "../../..");
/** Lantern (Part C fixture plan-good.json, hand-corrected) with the script applied as Script mode does. */
const lantern = (): ShotList => {
  const plan = ShotListSchema.parse(JSON.parse(readFileSync(join(root, "evals/judge/regressions/lantern/plan-good.json"), "utf8")));
  return applyScript(plan, parseScript(readFileSync(join(root, "evals/judge/regressions/lantern/script.txt"), "utf8")));
};

/**
 * Desert Sunset s2, rider on the camel: CONSTRUCTED from the saved fragments of that film (rider appearance and camel
 * description from evals/judge/regressions/meta.json + clips.json); the film's own s2 plan JSON was not saved.
 */
const desert = (): ShotList => ShotListSchema.parse({
  title: "Desert Sunset",
  characters: [{ id: "c1", name: "Rider", description: "A solitary traveler traversing the dunes.",
    appearance: { face: "Weathered profile with a sharp jawline and dark skin", hair: "Hidden beneath a turban", build: "Lean and athletic", outfit: "A loose desert tunic in tan cotton, and dark trousers", footwear: "Leather desert boots", accessories: ["a red turban"] } }],
  subjects: [{ id: "s1", kind: "animal", name: "Camel", description: "A sturdy single-humped camel carrying the rider.", carries: ["c1"] }],
  locations: [{ id: "l1", name: "Thar Desert Dunes", description: "Tall, rolling ridges of fine sand stretching to the horizon under a vast open sky.", interior: false, light: "Golden hour, low warm sun from the left, long soft shadows on the sand." }],
  anchors: [{ text: "the Rider's red turban", characterId: "c1" }],
  shots: [
    { id: "sh1", order: 1, characterIds: ["c1"], subjectIds: ["s1"], locationId: "l1", camera: "wide", angle: "high", facing: "side", direction: "ltr",
      firstFrame: "Wide shot, high angle; the rider sits on the camel far away on the dune crest, in the right third.", action: "The camel walks slowly along the dune crest carrying the rider.",
      spec: { size: "extreme_wide", third: "right" } },
    { id: "sh2", order: 2, characterIds: ["c1"], subjectIds: ["s1"], locationId: "l1", camera: "medium", facing: "side", direction: "ltr", cameraMove: "tracking",
      firstFrame: "Medium-wide shot, eye level, left third; the rider sits upright on the camel's back, reins in his right hand, the camel mid-stride on the dune crest.",
      action: "The camel paces forward rhythmically while carrying the rider across the dune.", endState: "The camel is mid-stride near the right of the dune crest, the rider still upright on its back.",
      spec: { size: "medium_wide", third: "left", facing: "right", eyeLine: "the sun low over the dunes ahead", mood: "quiet resolve", negatives: ["a second camel", "a person walking beside the camel"] } },
  ],
});

describe("Shot Spec v2: old plans load and resolve from their older fields", () => {
  it("a plan without any spec resolves every field (defaults from camera/angle/facing/cameraMove/direction)", () => {
    const l = lantern();
    const r = resolveSpec(l, l.shots.find((s) => s.id === "sh3")!);
    expect(r).toMatchObject({ size: "medium", angle: "eye_level", cameraHeight: "eye", lensMm: 50, third: "centre", facing: "away", headroom: "normal", move: "static", time: "blue dusk" });
    expect(r.wardrobe[0]!.outfit).toBe("long deep-red wool hooded cloak that reaches the ground, hood down; simple dark leather boots");
    expect(r.sources.size).toBe("derived");
  });
  it("Script mode: the script's own words win (sh1 'small in the frame, seen from behind'; sh5 'turns her head toward the right ... in profile')", () => {
    const l = lantern();
    const s1 = resolveSpec(l, { ...l.shots[0]!, spec: { size: "close", facing: "toward" } }); // a planner value the script contradicts
    expect([s1.size, s1.facing, s1.sources.size, s1.sources.facing]).toEqual(["wide", "away", "script", "script"]);
    const s5 = resolveSpec(l, l.shots.find((s) => s.id === "sh5")!);
    expect([s5.size, s5.facing]).toEqual(["medium", "right"]);
  });
  it("the eye-line rule lives in the compiler: a medium/close person facing the camera turns three-quarter, unless the shot asks for a look into the lens", () => {
    const l = lantern();
    const sh2 = l.shots.find((s) => s.id === "sh2")!;
    expect(resolveSpec(l, { ...sh2, scriptText: undefined, facing: "camera" }).facing).toBe("three_quarter");
    expect(resolveSpec(l, { ...sh2, scriptText: undefined, facing: "camera", action: "She looks straight into the camera." }).facing).toBe("toward");
  });
  it("every camera preset has Wan wording", () => {
    for (const p of CAMERA_PRESETS) expect(WAN_MOVE[p]).toMatch(/camera|drone/i);
  });
});

describe("compiled prompts: Lantern s1", () => {
  const l = lantern();
  const spec = resolveSpec(l, l.shots[0]!);
  const kf = compileKeyframePrompt(spec, { images: ["Image 1 is a face reference for identity only: The Woman's face and hair"] });
  const video = compileVideoPrompt(spec);
  it("the keyframe prompt: images, composition from the fields, the script verbatim, wardrobe lock, place, light, lens", () => {
    expect(kf).toMatch(/^A real candid 35mm film still, true muted colours.*\. Image 1 is a face reference/); // the film look first (2026-11-23)
    expect(kf.length).toBeLessThanOrEqual(1900);
    expect(kf).toContain("Composition: a wide shot, eye level, the camera at eye height; The Woman in the centre of the frame, seen from behind, facing away from the camera, small in the frame: at most one fifth of the frame's height, with the place filling most of the picture; plenty of open space above");
    // Part 2 item 4: the keyframe gets the script up to the change; the change ("raises the lantern") is video only
    expect(kf).toContain(`The opening moment of the script for this shot, word for word: ${l.shots[0]!.scriptText!.replace(/ She slowly raises the lantern above her head\.$/, "").replace(/[.\s]+$/, "")}`);
    expect(kf).not.toContain("raises the lantern above her head");
    expect(kf).toContain("Wardrobe, exactly the same in every shot: long deep-red wool hooded cloak that reaches the ground, hood down; simple dark leather boots");
    expect(kf).toContain("Light, the same in every shot of this scene: Blue dusk, the sky deep blue");
    expect(kf).toContain("35mm lens");
    expect(kf).not.toMatch(/never into the lens/); // seen from behind: no face to turn
  });
  it("the Wan prompt: the preset's wording, size and placement, action -> end state, wardrobe, light", () => {
    expect(video).toMatch(/^Camera: Static locked-off camera on a tripod, the frame does not move\. Framing: wide\. A wide shot, eye level, The Woman in the centre of the frame, seen from behind/);
    expect(video).toContain("It ends with: She stands with the lantern raised high over her head.");
    expect(video).toContain("The Woman wears exactly: long deep-red wool hooded cloak");
    expect(video).toContain("Light, the same throughout the shot: Blue dusk");
  });
  it("deterministic: same spec, same prompts", () => {
    expect(compileKeyframePrompt(resolveSpec(lantern(), lantern().shots[0]!), { images: ["Image 1 is a face reference for identity only: The Woman's face and hair"] })).toBe(kf);
    expect(compileVideoPrompt(resolveSpec(lantern(), lantern().shots[0]!))).toBe(video);
  });
  it("per-place natural light: a place's lightChange reaches its later shots only", () => {
    const p = lantern();
    p.locations.find((x) => x.id === "l5")!.lightChange = "the dusk deepens toward night";
    const at = p.shots.filter((s) => s.locationId === "l5").map((s) => resolveSpec(p, s).lightChange);
    expect(at).toEqual([undefined, "the dusk deepens toward night"]);
    expect(compileVideoPrompt(resolveSpec(p, p.shots.filter((s) => s.locationId === "l5")[1]!))).toContain("The light changes only gently and naturally: the dusk deepens toward night");
  });
});

describe("compiled prompts: Desert s2, rider on the camel (constructed fixture)", () => {
  const d = desert();
  const spec = resolveSpec(d, d.shots[1]!);
  it("the plan's spec fields drive both prompts", () => {
    expect(spec).toMatchObject({ size: "medium_wide", third: "left", facing: "right", move: "tracking", lensMm: 35, eyeLine: "the sun low over the dunes ahead", mood: "quiet resolve", anchors: ["the Rider's red turban"] });
    const kf = compileKeyframePrompt(spec);
    expect(kf).toContain("Composition: a medium-wide shot (head to knees), eye level, the camera at eye height; Rider in the left third of the frame, facing screen-right, in profile; a little space above the head");
    expect(kf).toContain("In the frame: Camel: A sturdy single-humped camel carrying the rider");
    expect(kf).toContain("Continuity: the Rider's red turban, exactly as in every other shot");
    expect(kf).toContain("Mood: quiet resolve");
    const video = compileVideoPrompt(spec);
    expect(video).toMatch(/^Camera: The camera tracks smoothly alongside the subject at the same pace\./);
    expect(video).toContain("The camel paces forward rhythmically while carrying the rider across the dune.");
    expect(video).toContain("It ends with: The camel is mid-stride near the right of the dune crest");
    expect(video).toContain("Their eyes stay on the sun low over the dunes ahead the whole time, never on the camera.");
    expect(video).toContain("Rider wears exactly: A loose desert tunic in tan cotton, and dark trousers; Leather desert boots; a red turban.");
  });
  it("negatives reach the keyframe only as one positive constraint, never the Wan prompt; they also compile apart", () => {
    expect(compileKeyframePrompt(spec)).toContain("The frame contains no second camel or person walking beside the camel.");
    expect(compileVideoPrompt(spec)).not.toMatch(/second camel|walking beside/);
    expect(compileNegative(spec)).toBe("a second camel, a person walking beside the camel, eye contact with the camera");
  });
  it("the user's own camera words win over the preset", () => {
    const s = resolveSpec(d, { ...d.shots[1]!, cameraMoveText: "drone follow shot from behind" });
    expect(compileVideoPrompt(s)).toMatch(/^Camera: drone follow shot from behind\./);
  });
  it("an empty landscape compiles as empty", () => {
    const e = resolveSpec(d, { ...d.shots[0]!, characterIds: [], subjectIds: [] });
    expect(e.negatives).toEqual(["people", "animals"]);
    expect(compileKeyframePrompt(e)).toContain("The place is empty: only the place itself is in the frame");
    expect(compileKeyframePrompt(e)).toContain("The frame contains no people or animals.");
  });
});

describe("planner checks: composition varies, one screen direction per place", () => {
  it("Lantern (plan-good), Desert and the fixture planner reply pass", () => {
    expect(checkContinuity(lantern())).toEqual([]);
    expect(checkContinuity(desert())).toEqual([]);
    const fixture = ShotListSchema.parse(JSON.parse(readFileSync(join(root, "fixtures/llm/shotlist/default.json"), "utf8")));
    expect(checkContinuity(fixture)).toEqual([]);
  });
  it("two consecutive shots with the same size + third + facing -> repair; changing the third fixes it", () => {
    const d = desert();
    d.shots[0]!.spec = { size: "medium_wide", third: "left", facing: "right" };
    expect(checkComposition(d)).toEqual([`shots sh1 and sh2 follow each other with the same composition (size medium_wide, subject in the left third, facing right); change sh2's "spec.size", "spec.third" or "spec.facing"`]);
    d.shots[0]!.spec.third = "centre";
    expect(checkComposition(d)).toEqual([]);
  });
  it("screen-left vs screen-right in one place -> repair, unless turning round is the shot's action or it is another place", () => {
    const d = desert();
    d.shots[1]!.spec = { ...d.shots[1]!.spec, facing: "left" };
    d.shots[1]!.direction = null;
    expect(checkScreenFacing(d).join(" ")).toMatch(/shot sh2 faces left but shot sh1 in the same place \(l1\) faces right/);
    expect(checkScreenFacing({ ...d, shots: d.shots.map((s) => (s.id === "sh2" ? { ...s, change: { kind: "action" as const, text: "the rider turns the camel back" } } : s)) })).toEqual([]);
    expect(checkScreenFacing({ ...d, shots: d.shots.map((s) => (s.id === "sh2" ? { ...s, locationId: "l2" } : s)) })).toEqual([]);
  });
});

describe("planner style calm wide (off unless picked)", () => {
  const calm = (sizes: string[], moves: string[] = []) => ({ ...desert(), style: "calm_wide" as const,
    shots: sizes.map((size, i) => ({ ...desert().shots[0]!, id: `s${i + 1}`, order: i + 1, spec: { size: size as never, third: (["left", "centre", "right"] as const)[i % 3], ...(moves[i] ? { move: moves[i] as never } : {}) } })) });
  it("default style: no calm-wide rule", () => {
    expect(checkCalmWide({ ...calm(["wide", "medium", "close", "close"]), style: undefined })).toEqual([]);
  });
  it("exactly one close-up, the rest wide, the camera locked off", () => {
    expect(checkCalmWide(calm(["extreme_wide", "wide", "close", "wide"]))).toEqual([]);
    expect(checkCalmWide(calm(["extreme_wide", "wide", "wide", "wide"])).join(" ")).toMatch(/exactly ONE close-up.*got 0/);
    expect(checkCalmWide(calm(["close", "wide", "close", "wide"])).join(" ")).toMatch(/got 2: s1, s3/);
    expect(checkCalmWide(calm(["medium", "medium", "close", "wide"])).join(" ")).toMatch(/mostly wide shots.*s1, s2/);
    expect(checkCalmWide(calm(["wide", "wide", "close", "wide"], ["orbit"])).join(" ")).toMatch(/locked off.*s1/);
  });
});

describe("parity P1: the Gemini keyframe prompt", () => {
  const l = lantern();
  const spec = resolveSpec(l, l.shots[0]!);
  const g = compileGeminiKeyframePrompt(spec, { images: ["Image 1 is The Woman: keep this person's face, hair, build and clothes exactly"] });
  it("images first, a film still, the script's words, the place, ONE look preset, no klein adjective pile", () => {
    expect(g).toMatch(/^Image 1 is The Woman.*A still frame from a feature film\./);
    expect(g).toContain(spec.scriptText!.split(".")[0]!.trim());
    expect(g).toMatch(/Kodak Vision3/);
    expect(g).not.toMatch(/no beauty filter|not an illustration or a render/);
    expect(g.length).toBeLessThan(kfLen(spec));
  });
  it("M1c: frames with people carry the character-detail line; wide framings add the small-in-frame clause", () => {
    const toward = { ...spec, facing: "toward" as const };
    expect(compileGeminiKeyframePrompt(toward)).toContain("Character detail: real skin with pores");
    expect(compileGeminiKeyframePrompt({ ...toward, size: "wide" })).toContain("Faces stay sharp and fully detailed");
    expect(compileGeminiKeyframePrompt({ ...toward, size: "close" })).not.toContain("Faces stay sharp");
    expect(compileGeminiKeyframePrompt({ ...toward, people: 0 })).not.toContain("Character detail");
    // the Lantern woman is seen from behind: no face words
    expect(g).toContain("Character detail: individual strands of hair");
    expect(g).not.toContain("catchlights");
  });
  it("look preset follows the light", () => {
    expect(lookFor({ light: "street lamps at night", time: undefined } as never)).toBe("night-sodium");
    expect(lookFor({ light: "low sun at sunset" } as never)).toBe("golden-handheld");
    expect(lookFor({ light: "overcast" } as never)).toBe("35mm-daylight");
  });
});
const kfLen = (spec: Parameters<typeof compileKeyframePrompt>[0]) => compileKeyframePrompt(spec, {}).length + 400;
