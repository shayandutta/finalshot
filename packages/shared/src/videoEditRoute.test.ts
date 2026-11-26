import { describe, expect, it } from "vitest";
import { parseParams } from "./nodeTypes";
import { ShotListSchema, type ShotList } from "./shotList";
import { altClipUsd, performanceFor, performanceOptions, performancePrompt, setShotPerformance, worldEditFor, worldEditPrompt, worldEditSkip, worldEditUsd } from "./videoEditRoute";

const looks = { face: "f", hair: "h", build: "b", outfit: "o", footwear: "w" };
const real = { assetId: "vid1", assetKey: "uploads/u1/vid1.mp4", inSec: 0, outSec: 4 };
/** An M1 Room-to-anywhere plan: s1 real (room), s2 the switch (room), s3 + s4 + s5 in Tokyo (world B). */
const plan = (over: Partial<ShotList> = {}, shots: Partial<ShotList["shots"][number]>[] = []): ShotList => ShotListSchema.parse({
  title: "T", characters: [{ id: "c1", name: "Mira", description: "A woman.", appearance: looks }], subjects: [],
  locations: [{ id: "l1", name: "Bedroom", description: "Her small bedroom." }, { id: "l2", name: "Shibuya crossing", description: "The scramble crossing at night, neon signs." }],
  beats: [{ id: "b1", kind: "hook", text: "x", importance: 1 }],
  shots: [
    { spec: { realFootage: real }, durationSec: 4 },
    { spec: { transitionOut: "snap_flash" }, durationSec: 3 },
    { locationId: "l2", durationSec: 5 },
    { locationId: "l2", durationSec: 2 },
    { locationId: "l2", durationSec: 4 },
  ].map((s, i) => ({ id: `s${i + 1}`, order: i + 1, beatId: "b1", characterIds: ["c1"], locationId: "l1", camera: "medium", firstFrame: "Mira.", action: "She talks to camera.", ...s, ...(shots[i] ?? {}) })),
  voiceTrack: { assetId: "vid1", source: "world_a", offsetSec: 0 },
  ...over,
});

describe("worldEditFor (gap #19)", () => {
  it("off by default: no param on any shot", () => {
    const p = plan();
    expect(p.shots.map((s) => worldEditFor(p, s.id, false))).toEqual([undefined, undefined, undefined, undefined, undefined]);
  });
  it("on: each world-B shot edits the real video's segment under it on the film timeline (+ the voice offset)", () => {
    const p = plan();
    expect(worldEditFor(p, "s3", true)).toEqual({ assetId: "vid1", assetKey: "uploads/u1/vid1.mp4", inSec: 7, outSec: 12, place: "Shibuya crossing: The scramble crossing at night, neon signs." });
    expect(worldEditFor(p, "s5", true)).toMatchObject({ inSec: 14, outSec: 18 });
    expect(worldEditFor(plan({ voiceTrack: { assetId: "vid1", source: "world_a", offsetSec: 1.5 } }), "s3", true)).toMatchObject({ inSec: 8.5, outSec: 13.5 });
  });
  it("Leftovers L2: the segment follows the editor's timeline: a bridge, a cold open and a dissolve move it (shotSpans did not)", () => {
    // the switch is a world swap with its bridge (MORPH_BRIDGES=1): on a transition film the bridge is on screen 2 s
    const swap = plan({ style: "transition" }, [{}, { spec: { transitionOut: "world_swap" } }]);
    expect(worldEditFor(swap, "s3", true)).toMatchObject({ inSec: 7, outSec: 12 }); // bridges off: no shift
    expect(worldEditFor(swap, "s3", true, { MORPH_BRIDGES: "1" })).toMatchObject({ inSec: 9, outSec: 14 });
    expect(worldEditFor(swap, "s5", true, { MORPH_BRIDGES: "1" })).toMatchObject({ inSec: 16, outSec: 20 });
    // a cold open (a 0.5 s flash of a later shot before shot 1) shifts everything by 0.5 s
    expect(worldEditFor(plan({ coldOpen: { shotId: "s4" } }), "s3", true)).toMatchObject({ inSec: 7.5, outSec: 12.5 });
    // a dissolve into s5 (time passes) overlaps s4 by 0.5 s: s5 starts 0.5 s earlier on the film
    expect(worldEditFor(plan({}, [{}, {}, {}, {}, { timePasses: true }]), "s5", true)).toMatchObject({ inSec: 13.5, outSec: 17.5 });
    // with the voice offset on top
    expect(worldEditFor(plan({ style: "transition", voiceTrack: { assetId: "vid1", source: "world_a", offsetSec: 1.5 } }, [{}, { spec: { transitionOut: "world_swap" } }]), "s3", true, { MORPH_BRIDGES: "1" })).toMatchObject({ inSec: 10.5 });
  });
  it("world-A shots, real footage and shots outside the 3-10 s window keep the generated route (with why)", () => {
    const p = plan();
    expect(worldEditFor(p, "s1", true)).toBeUndefined();
    expect(worldEditSkip(p, "s2")).toBe("not a world-B shot");
    expect(worldEditSkip(p, "s4")).toMatch(/2 s is outside/);
  });
  it("only for M1: the voice must be the real video's own audio, and a real opening must exist", () => {
    expect(worldEditSkip(plan({ voiceTrack: { assetId: "a1", source: "audio", offsetSec: 0 } }), "s3")).toMatch(/not M1/);
    expect(worldEditSkip(plan({}, [{ spec: {} }]), "s3")).toMatch(/no real opening/);
    expect(worldEditSkip(plan({}, [{}, { spec: {} }]), "s3")).toBe("not a transition film");
  });
  it("the param survives the shot_video schema (a fresh build keeps it)", () => {
    const worldEdit = worldEditFor(plan(), "s3", true)!;
    expect(parseParams("shot_video", { motionPrompt: "x", durationSec: 5, worldEdit }).worldEdit).toEqual(worldEdit);
  });
  it("prices the segment at $0.168/s (fal llms.txt)", () => {
    expect(worldEditUsd(5)).toBeCloseTo(0.84, 4);
    expect(altClipUsd({ worldEdit: worldEditFor(plan(), "s3", true) })).toBeCloseTo(0.84, 4);
    expect(altClipUsd({})).toBe(0);
  });
  it("the prompt keeps the person and swaps only the place, naming @Image1 only when sent", () => {
    expect(worldEditPrompt("Shibuya crossing: night.", true)).toMatch(/same face.*mouth movements.*Change only the surroundings.*Shibuya crossing: night, looking like the place in @Image1/);
    expect(worldEditPrompt("Shibuya", false)).not.toMatch(/@Image1/);
  });
});

describe("performance clip (gap #20)", () => {
  const clip = { assetId: "perf1", assetKey: "uploads/u1/perf1.mp4", inSec: 1, outSec: 7.5, part: "body" as const };
  it("setShotPerformance puts the clip on the shot and grows the shot to the clip's whole seconds", () => {
    const p = setShotPerformance(plan(), "s3", clip);
    const s3 = p.shots.find((s) => s.id === "s3")!;
    expect(s3.spec?.performance).toEqual(clip);
    expect(s3.durationSec).toBe(7);
    expect(setShotPerformance(p, "s3", null).shots.find((s) => s.id === "s3")!.spec?.performance).toBeUndefined();
  });
  it("refuses clips outside 2-10 s, unknown shots and real footage", () => {
    expect(() => setShotPerformance(plan(), "s3", { ...clip, outSec: 2 })).toThrow(/at least 2 s/);
    expect(() => setShotPerformance(plan(), "s3", { ...clip, outSec: 12 })).toThrow(/at most 10 s/);
    expect(() => setShotPerformance(plan(), "sX", clip)).toThrow(/no shot/);
    expect(() => setShotPerformance(plan(), "s1", clip)).toThrow(/real footage/);
  });
  it("performanceFor: off by default, clamped to the shot, never with a world edit", () => {
    const p = setShotPerformance(plan(), "s3", clip);
    expect(performanceFor(p, "s3", false)).toBeUndefined();
    expect(performanceFor(p, "s3", true)).toEqual({ ...clip, outSec: 7.5 });
    expect(performanceFor(p, "s3", true, true)).toBeUndefined();
    expect(performanceFor(p, "s5", true)).toBeUndefined();
    const short = { ...p, shots: p.shots.map((s) => (s.id === "s3" ? { ...s, durationSec: 3 } : s)) };
    expect(performanceFor(short, "s3", true)).toMatchObject({ inSec: 1, outSec: 4 });
    expect(altClipUsd({ performance: performanceFor(p, "s3", true) })).toBeCloseTo(6.5 * 0.126, 4);
  });
  it("the param survives the shot_video schema; the prompt names the part", () => {
    expect(parseParams("shot_video", { motionPrompt: "x", durationSec: 5, performance: clip }).performance).toEqual(clip);
    expect(performancePrompt("face")).toMatch(/facial expressions, head movements and mouth movements/);
    expect(performancePrompt("body", "She waves.")).toMatch(/body movements.*She waves\.$/);
  });
});

describe("performanceOptions (Leftovers L2: the card's availability)", () => {
  it("off unless PERFORMANCE_TRANSFER=1; needs FAL_KEY outside mock mode; never the key", () => {
    expect(performanceOptions({})).toMatchObject({ available: false, reason: expect.stringMatching(/PERFORMANCE_TRANSFER/) });
    expect(performanceOptions({ PERFORMANCE_TRANSFER: "1", PROVIDER_MODE: "paid" })).toMatchObject({ available: false, reason: "needs FAL_KEY" });
    const on = performanceOptions({ PERFORMANCE_TRANSFER: "1", PROVIDER_MODE: "paid", FAL_KEY: "secret-key" });
    expect(on).toEqual({ available: true, usdPerSec: 0.126, minSec: 2, maxSec: 10 });
    expect(JSON.stringify(on)).not.toContain("secret-key");
    expect(performanceOptions({ PERFORMANCE_TRANSFER: "1", PROVIDER_MODE: "mock" }).available).toBe(true);
  });
});
