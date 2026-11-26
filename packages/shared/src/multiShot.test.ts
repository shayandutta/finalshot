import { describe, expect, it } from "vitest";
import { chooseCuts, groupOf, klingMultiPrompt, multiShotGroups, multiShotOn, plannedCuts, seedanceMultiShotPrompt } from "./multiShot";
import { ShotListSchema, type ShotList } from "./shotList";

const looks = { face: "f", hair: "h", build: "b", outfit: "o", footwear: "w" };
const plan = (shots: Partial<ShotList["shots"][number]>[]): ShotList => ShotListSchema.parse({
  title: "T", characters: [{ id: "c1", name: "Mira", description: "A woman.", appearance: looks }], subjects: [],
  locations: [{ id: "l1", name: "Room", description: "A room." }, { id: "l2", name: "Street", description: "A street." }],
  beats: [{ id: "b1", kind: "hook", text: "x", importance: 1 }],
  shots: shots.map((s, i) => ({ id: `s${i + 1}`, order: i + 1, beatId: "b1", characterIds: ["c1"], locationId: "l1", camera: "medium", firstFrame: "Mira.", action: "She walks.", durationSec: 4, ...s })),
});
const KLING = "fal-ai/kling-video/v3/pro/image-to-video";
const SEED = "bytedance/seedance-2.0/image-to-video";
const all = (model: string) => () => model;
const ids = (p: ShotList, route: (s: { id: string }) => string | undefined) => multiShotGroups(p, route).map((g) => g.shotIds);

describe("multiShotOn", () => {
  it("is off unless MULTI_SHOT=1", () => {
    expect(multiShotOn({})).toBe(false);
    expect(multiShotOn({ MULTI_SHOT: "0" })).toBe(false);
    expect(multiShotOn({ MULTI_SHOT: "1" })).toBe(true);
  });
});

describe("multiShotGroups: the grouping rule", () => {
  it("groups 2-3 consecutive continuing shots in one place, never more than 3", () => {
    const p = plan([{ durationSec: 3 }, { continues: true, durationSec: 3 }, { continues: true, durationSec: 3 }, { continues: true, durationSec: 3 }]);
    const g = multiShotGroups(p, all(KLING));
    expect(g.map((x) => x.shotIds)).toEqual([["s1", "s2", "s3"]]); // s4 alone: not a group
    expect(g[0]).toMatchObject({ id: "s1+s2+s3", model: KLING, durations: [3, 3, 3], totalSec: 9 });
    expect(groupOf(g, "s2")).toMatchObject({ index: 1 });
    expect(groupOf(g, "s4")).toBeUndefined();
  });
  it("needs `continues` on every shot after the first", () => {
    expect(ids(plan([{}, {}, { continues: true }]), all(KLING))).toEqual([["s2", "s3"]]);
    expect(ids(plan([{}, {}, {}]), all(KLING))).toEqual([]);
  });
  it("never across locations (even if a plan says continues)", () => {
    const p = plan([{}, {}]);
    const moved = { ...p, shots: p.shots.map((s) => (s.id === "s2" ? { ...s, continues: true, locationId: "l2" } : s)) };
    expect(ids(moved, all(KLING))).toEqual([]);
    const noPlace = { ...p, shots: p.shots.map((s) => ({ ...s, locationId: null, continues: s.id === "s2" })) };
    expect(ids(noPlace, all(KLING))).toEqual([]);
  });
  it("never across another script scene in the same place (blocking scene)", () => {
    expect(ids(plan([{ scene: 1 }, { continues: true, scene: 2 }]), all(KLING))).toEqual([]);
    expect(ids(plan([{ scene: 1 }, { continues: true, scene: 1 }]), all(KLING))).toEqual([["s1", "s2"]]);
  });
  it("never across a time jump, a light change or a non-cut transition", () => {
    expect(ids(plan([{}, { continues: true, timePasses: true }]), all(KLING))).toEqual([]);
    expect(ids(plan([{}, { continues: true, spec: { lightChange: "the sun bursts" } as never }]), all(KLING))).toEqual([]);
    expect(ids(plan([{ spec: { transitionOut: "morph" } as never }, { continues: true }]), all(KLING))).toEqual([]);
    expect(ids(plan([{ spec: { transitionOut: "cut" } as never }, { continues: true }]), all(KLING))).toEqual([["s1", "s2"]]);
  });
  it("never with real footage or a living still", () => {
    expect(ids(plan([{}, { continues: true, spec: { realFootage: { assetId: "a", assetKey: "k", inSec: 0, outSec: 2 } } as never }]), all(KLING))).toEqual([]);
    expect(ids(plan([{}, { continues: true, motion: "ambient" }]), all(KLING))).toEqual([]);
  });
  it("never across model routes (fal:mix: a hero shot on Seedance stays apart from Kling shots)", () => {
    const p = plan([{}, { continues: true }, { continues: true }]);
    const route = (s: { id: string }) => (s.id === "s2" ? SEED : KLING);
    expect(ids(p, route)).toEqual([]);
    const route2 = (s: { id: string }) => (s.id === "s3" ? SEED : KLING);
    expect(ids(p, route2)).toEqual([["s1", "s2"]]);
  });
  it("only models with a documented multi-shot input; an ineligible shot (route undefined) breaks the run", () => {
    const p = plan([{}, { continues: true }, { continues: true }]);
    expect(ids(p, all("fal-ai/kling-video/v2.6/pro/image-to-video"))).toEqual([]);
    expect(ids(p, all("bytedance/seedance-2.0/reference-to-video"))).toEqual([]);
    expect(ids(p, all("bytedance/seedance-2.0/mini/image-to-video"))).toEqual([]);
    expect(ids(p, (s) => (s.id === "s2" ? undefined : SEED))).toEqual([]);
    expect(ids(p, all(SEED))).toEqual([["s1", "s2", "s3"]]);
  });
  it("keeps the total within the model's maximum (15 s) and minimum (Kling 3 s, Seedance 4 s)", () => {
    expect(ids(plan([{ durationSec: 8 }, { continues: true, durationSec: 8 }]), all(KLING))).toEqual([]);
    expect(ids(plan([{ durationSec: 6 }, { continues: true, durationSec: 6 }, { continues: true, durationSec: 6 }]), all(KLING))).toEqual([["s1", "s2"]]);
    expect(ids(plan([{ durationSec: 1 }, { continues: true, durationSec: 2 }]), all(SEED))).toEqual([]);
    expect(ids(plan([{ durationSec: 1 }, { continues: true, durationSec: 2 }]), all(KLING))).toEqual([["s1", "s2"]]);
  });
  it("is deterministic in plan order (shots listed out of order)", () => {
    const p = plan([{}, { continues: true }]);
    expect(ids({ ...p, shots: [...p.shots].reverse() } as ShotList, all(KLING))).toEqual([["s1", "s2"]]);
  });
});

describe("request pieces", () => {
  it("Kling multi_prompt: one element per shot with its own seconds as a string", () => {
    expect(klingMultiPrompt(["a", "b"], [3, 4.4])).toEqual([{ prompt: "a", duration: "3" }, { prompt: "b", duration: "4" }]);
  });
  it("Seedance: one prompt with Shot N labels and the total length", () => {
    const p = seedanceMultiShotPrompt(["She lifts the cup.", "She  drinks."], [3, 4]);
    expect(p.split("\n")).toEqual([
      "7-second sequence of 2 shots in the same place, one continuous action, a hard cut on the action between shots.",
      "Shot 1 (about 3 seconds): She lifts the cup.",
      "Shot 2 (about 4 seconds): She drinks.",
    ]);
  });
});

describe("cut points", () => {
  it("planned cuts scale to the real clip length", () => {
    expect(plannedCuts([3, 3, 4], 10)).toEqual([3, 6]);
    expect(plannedCuts([3, 3], 5)).toEqual([2.5]);
  });
  it("snaps to the nearest detected cut inside the window, else keeps the planned time", () => {
    expect(chooseCuts([3, 6], [2.8, 6.1, 9.0], 10)).toEqual([{ at: 2.8, source: "scene cut (ffmpeg)" }, { at: 6.1, source: "scene cut (ffmpeg)" }]);
    expect(chooseCuts([3, 6], [4.5], 10)).toEqual([{ at: 3, source: "planned (no cut found)" }, { at: 6, source: "planned (no cut found)" }]);
  });
});
