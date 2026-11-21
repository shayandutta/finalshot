import { describe, expect, it } from "vitest";
import { isPublicPlace, saysAlone, verbInText, wordStem } from "./words";
import { checkActionLocks, checkFootwear, checkScript, checkTargetLength, scriptSceneMax } from "./shotList";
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
