import { describe, expect, it } from "vitest";
import { isPublicPlace, saysAlone, verbInText, wordStem } from "./words";
import { checkActionLocks, checkEmptyPublicPlaces, checkFootwear, checkScript, checkTargetLength, scriptSceneMax } from "./shotList";
import { keyframeGateProblems, type ShotVerdict } from "./continuity";

describe("word stems (supervisor review 1c)", () => {
  it("matches verb forms", () => {
    for (const [a, b] of [["walks", "walking"], ["drives", "driving"], ["drive", "drives"], ["runs", "running"], ["haggles", "haggling"], ["reads", "read"], ["stopped", "stops"]]) expect(wordStem(a!)).toBe(wordStem(b!));
  });
  it("finds the lock's verb in the plan text, not a paraphrase", () => {
    expect(verbInText("reads a letter", "Julian is reading the letter by the window")).toBe(true);
    expect(verbInText("walks", "Elena strides through the crowd")).toBe(false);
  });
});

describe("crowds (supervisor review 3)", () => {
  it("public places allow passers-by unless the text says alone", () => {
    expect(isPublicPlace("A neon-lit city street in the rain")).toBe(true);
    expect(isPublicPlace("A small bedroom with a single bed")).toBe(false);
    expect(saysAlone("She walks alone down the empty street")).toBe(true);
  });
});

describe("planner checks (supervisor review 2a, 2b, 5)", () => {
  it("script scenes scale with the film length", () => {
    expect(scriptSceneMax(30)).toBe(6);
    expect(scriptSceneMax(60)).toBe(12);
    expect(checkScript(Array(7).fill("x"), 60)).toEqual([]);
    expect(checkScript(Array(7).fill("x"), 30)).toHaveLength(1);
  });
  it("a structure reference's shot count wins over the 3-5 s rule", () => {
    const list = { shots: Array.from({ length: 12 }, () => ({})) } as never;
    expect(checkTargetLength(list, 29, 5)).toHaveLength(1); // 6-9 by the default rule
    expect(checkTargetLength(list, 29, 5, { min: 12, max: 12 })).toEqual([]);
  });
  it("barefoot only when the user asked", () => {
    const list = { characters: [{ name: "Kai", appearance: { footwear: "Barefoot" } }] } as never;
    expect(checkFootwear(list, "A runner sprints across the water")).toHaveLength(1);
    expect(checkFootwear(list, "A barefoot runner sprints across the water")).toEqual([]);
  });
  it("D8: a public place is never made empty unless the user said so; an empty cup is fine", () => {
    const list = (loc: string, ff: string) => ({ locations: [{ id: "l1", name: "Main street", description: loc }], shots: [{ id: "s1", locationId: "l1", firstFrame: ff, action: "She waits." }] }) as never;
    expect(checkEmptyPublicPlaces(list("A deserted city street at dusk.", "Wide shot."), "A girl waits for the bus on a city street")).toHaveLength(1);
    expect(checkEmptyPublicPlaces(list("A city street at dusk.", "The empty street, nobody around."), "A girl waits for the bus")).toHaveLength(1);
    expect(checkEmptyPublicPlaces(list("A city street at dusk.", "An empty coffee cup on the bench."), "A girl waits for the bus")).toEqual([]);
    expect(checkEmptyPublicPlaces(list("A deserted city street at dusk.", "Wide shot."), "A girl alone on an empty street at night")).toEqual([]);
    const field = { locations: [{ id: "l1", name: "Meadow", description: "A deserted meadow." }], shots: [] } as never;
    expect(checkEmptyPublicPlaces(field, "A fox in a meadow")).toEqual([]);
  });
  it("an action lock keeps the user's verb", () => {
    const shots = [{ action: "Elena strides through the crowd", firstFrame: "Medium shot" }];
    expect(checkActionLocks({ locks: [{ kind: "action", text: "walks" }], shots } as never)).toHaveLength(1);
    expect(checkActionLocks({ locks: [{ kind: "action", text: "walks" }], shots: [{ action: "Elena walking", firstFrame: "x" }] } as never)).toEqual([]);
  });
});

describe("references are not shots (supervisor review 1a, 1b)", () => {
  const no = (reason: string) => ({ answer: "no" as const, reason });
  const yes = { answer: "yes" as const, reason: "ok" };
  const v = (checks: Record<string, unknown>, people: number): ShotVerdict =>
    ({ score: "green", medium: "photograph", people, samePersonRepeated: false, reason: "r", checks: { photograph: yes, peopleCount: yes, ...checks } } as unknown as ShotVerdict);
  it("a place plate never fails for a missing person, pose or action", () => {
    const verdict = v({ cameraSize: no("empty wide shot"), pose: no("Arthur is missing"), action: no("nobody cooks") }, 0);
    expect(keyframeGateProblems(verdict, 0, { reference: "place" })).toEqual([]);
  });
  it("a character sheet is judged on identity, outfit and anatomy only", () => {
    const verdict = v({ action: yes, setting: no("studio backdrop instead of water"), surface: no("studio floor instead of open water"), outfit: yes }, 1);
    expect(keyframeGateProblems(verdict, 1, { reference: "character" })).toEqual([]);
    expect(keyframeGateProblems(v({ outfit: no("red coat, planned grey") }, 1), 1, { reference: "character" })).toHaveLength(1);
  });
});

describe("Step 2 planner checks", async () => {
  const { checkDirections, checkShotList } = await import("./shotList");
  it("a climb says which way (Ridge at Dawn s2 went down the slope)", () => {
    expect(checkDirections({ shots: [{ id: "s2", action: "Maya scrambles up the steep rock face" }, { id: "s3", action: "She climbs the ridge" }] } as never)).toEqual([
      expect.stringContaining('shot s3 "climbs" has no direction'),
    ]);
  });
  it("a light event in one shot breaks the scene's light lock", () => {
    const list = {
      title: "t", characters: [], subjects: [], locks: [], beats: [], references: [], realPeople: [],
      locations: [{ id: "l1", name: "Ridge", description: "rock", interior: false, light: "Faint amber glow before sunrise" }],
      shots: [{ id: "s3", order: 1, characterIds: [], subjectIds: [], locationId: "l1", firstFrame: "Close-up, her eyes reflect a brilliant blinding burst of the rising sun", action: "She smiles", camera: "close", angle: "eye_level", facing: "side", cameraMove: "static", weight: 1, durationSec: 5, motion: "live" }],
    };
    expect(checkShotList(list as never).some((e) => /blinding/.test(e))).toBe(true);
  });
});

describe("editor handles: every shot but the payoff <= 4 s (Wan clip 5 s, >= 1 s handle)", async () => {
  const { assignDurations, minShotsWithHandles, shotCountRange } = await import("./shotList");
  const shot = (i: number, beatId?: string) => ({ id: `s${i}`, order: i, characterIds: [], subjectIds: [], locationId: null, firstFrame: "x", action: "x", camera: "wide", angle: "eye_level", facing: "side", cameraMove: "static", weight: 1, durationSec: 5, motion: "live", ...(beatId ? { beatId } : {}) });
  it("15 s needs 4 shots now (4 + 4 + 2.. + payoff 5), not 3 x 5 s", () => {
    expect(minShotsWithHandles(15, 5)).toBe(4);
    expect(minShotsWithHandles(5, 5)).toBe(1);
    expect(minShotsWithHandles(30, 5)).toBe(8);
    expect(shotCountRange(15, 5).min).toBe(4);
  });
  it("lengths: non-payoff shots <= 4 s, the payoff may take 5 s, total = target", () => {
    const list = { title: "t", characters: [], subjects: [], locations: [], locks: [], references: [], realPeople: [],
      beats: [{ id: "b1", kind: "hook", text: "x", importance: 2 }, { id: "b2", kind: "payoff", text: "x", importance: 3 }],
      shots: [shot(1, "b1"), shot(2, "b1"), shot(3, "b1"), shot(4, "b2")] };
    const out = assignDurations(list as never, 15, 5);
    const len = Object.fromEntries(out.shots.map((s) => [s.id, s.durationSec]));
    expect(len.s4).toBe(5);
    for (const id of ["s1", "s2", "s3"]) expect(len[id]).toBeLessThanOrEqual(4);
    expect(out.shots.reduce((a, s) => a + s.durationSec, 0)).toBe(15);
  });
});

describe("eye line in the Wan prompt (Ridge at Dawn s3 grinned into the lens)", async () => {
  const { eyeLineFor, motionPrompt } = await import("./realism");
  it("takes the planned target, defaults to the action, and stays out when the shot asks for the lens", () => {
    expect(eyeLineFor("Close-up, three-quarter, eyes on the sunrise over the range", "She smiles")).toBe("the sunrise over the range");
    expect(eyeLineFor("Medium shot of her climbing", "She climbs up the rock")).toBe("the action in front of them");
    expect(eyeLineFor("Close-up. She looks straight into the camera", "")).toBeUndefined();
    // Ridge at Dawn s3's real plan text: no "eyes on X", but a horizon and an upward look
    expect(eyeLineFor("Close-up, eye-level angle. Maya's weathered face fills the center of the frame, looking upward with wide eyes reflecting the natural light of the horizon, a slow smile curving her lips.", "Maya pulls herself over the final ledge, her eyes gazing upward as a slow, exhausted smile curves her lips.")).toBe("the horizon");
    expect(eyeLineFor("Close-up, she is looking upward, smiling", "She smiles")).toBe("the sky above");
  });
  it("the Wan prompt carries it", () => {
    expect(motionPrompt("She smiles.", "static", undefined, undefined, { eyeLine: "the sunrise over the range" })).toMatch(/Their eyes stay on the sunrise over the range the whole time, never on the camera\./);
  });
});
