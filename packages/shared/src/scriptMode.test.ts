import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { applyScript, checkScriptFidelity, parseScript, scriptedSeconds, scriptShotRange, scriptedView } from "./scriptMode";
import { checkContinuity, ShotListSchema, type ShotList } from "./shotList";
import { checkCameraMoves, scriptedMove } from "./shotSpec";

// Lantern (the owner's own script, 2026-11-22): evals/judge/regressions/lantern/script.txt is plan.json's "script",
// the text he wrote. plan.json is the BAD plan (4 places merged into l1, a filler shot); plan-good.json is
// hand-corrected from it (not a planner reply).
const dir = join(__dirname, "../../../evals/judge/regressions/lantern");
const script = readFileSync(join(dir, "script.txt"), "utf8");
const bad = ShotListSchema.parse(JSON.parse(readFileSync(join(dir, "plan.json"), "utf8")));
const good = ShotListSchema.parse(JSON.parse(readFileSync(join(dir, "plan-good.json"), "utf8")));
const scenes = parseScript(script);

describe("parseScript (Lantern)", () => {
  it("reads 5 scenes in order: 4 wilderness places + the stone house, no durations", () => {
    expect(scenes.map((s) => s.place)).toEqual(["salt flat", "snowy mountain pass", "sea cliff", "pine forest", "stone house"]);
    expect(scenes.every((s) => s.time === "blue dusk")).toBe(true);
    expect(scenes.some((s) => s.durationSec)).toBe(false);
  });
  it("allows exactly 5-6 shots: one per scene, the stone house a second one at its own 'Suddenly'", () => {
    expect(scenes.map((s) => s.parts.length)).toEqual([1, 1, 1, 1, 2]);
    expect(scriptShotRange(scenes)).toEqual({ min: 5, max: 6 });
    expect(scenes[4]!.parts[1]!.text.startsWith("Suddenly, a warm light turns on inside the house window")).toBe(true);
  });
  it("keeps each scene's text verbatim (parts join back to the scene)", () => {
    for (const sc of scenes) expect(script).toContain(sc.text);
    expect(scenes[0]!.text).toContain("She is small in the frame, seen from behind, holding an old brass lantern");
    expect(scenes[4]!.parts.map((p) => p.text).join(" ")).toBe(scenes[4]!.text);
  });
  it("reads the views and sizes the owner chose", () => {
    expect(scenes.map((s) => s.parts[0]!.facing)).toEqual(["away", "side", "away", "side", "side"]);
    expect(scenes[0]!.parts[0]!.camera).toBe("wide"); // small in the frame
    expect(scenes[4]!.parts[0]!.camera).toBe("medium"); // "Seen from a medium side view"
    expect(scenes[4]!.parts[1]!.camera).toBe("wide"); // "small in the frame as the dusk deepens"
  });
});

describe("checkScriptFidelity", () => {
  it("the bad Lantern plan fails: no scene numbers", () => {
    expect(checkScriptFidelity(scenes, bad)[0]).toMatch(/has no "scene"/);
  });
  it("the bad Lantern plan with its scenes filled in: merged places, the filler shot and the missing location all fail", () => {
    const scene: Record<string, number> = { sh1: 1, sh2: 2, sh3: 3, sh4: 4, sh5: 5, sh7: 5, sh8: 5 };
    const errors = checkScriptFidelity(scenes, { ...bad, shots: bad.shots.map((s) => ({ ...s, scene: scene[s.id] })) });
    expect(errors.some((e) => /location l1 is used for both "salt flat" and "snowy mountain pass"/.test(e))).toBe(true);
    expect(errors.some((e) => /scene 5 .* has 3 shots .* never a filler shot/.test(e))).toBe(true);
    expect(errors.some((e) => /shot sh5 .* has no location/.test(e))).toBe(true);
    expect(errors.some((e) => /shot sh7 .* location l1 "Wilderness Landscapes" is not stone house/.test(e))).toBe(true);
  });
  it("the corrected Lantern plan passes: 6 shots, 5 places, 5 locations (and Part A's place checks agree)", () => {
    expect(checkScriptFidelity(scenes, good)).toEqual([]);
    expect(checkContinuity(good)).toEqual([]);
    expect(good.shots).toHaveLength(6);
    expect(new Set(good.shots.map((s) => s.locationId)).size).toBe(5);
  });
  it("a reordered, dropped or unscripted shot fails", () => {
    const swap = good.shots.map((s) => (s.id === "sh2" ? { ...s, order: 3 } : s.id === "sh3" ? { ...s, order: 2 } : s));
    expect(checkScriptFidelity(scenes, { ...good, shots: swap }).join(" ")).toMatch(/keep the script's order/);
    const dropped = good.shots.filter((s) => s.id !== "sh4").map((s, i) => ({ ...s, order: i + 1 }));
    expect(checkScriptFidelity(scenes, { ...good, shots: dropped }).join(" ")).toMatch(/scene 4 .* has no shot/);
    const extra = [...good.shots, { ...good.shots[0]!, id: "sh9", order: 7, scene: 6 }];
    expect(checkScriptFidelity(scenes, { ...good, shots: extra }).join(" ")).toMatch(/scenes 1 to 5/);
  });
  it("a view or size that contradicts the script fails ('from behind' shot facing the camera, 'medium' shot planned wide)", () => {
    const shots = good.shots.map((s) => (s.id === "sh1" ? { ...s, facing: "camera" as const } : s.id === "sh5" ? { ...s, camera: "wide" as const } : s));
    const errors = checkScriptFidelity(scenes, { ...good, shots }).join("\n");
    expect(errors).toMatch(/shot sh1: the script says ".*seen from behind.*" so "facing" is "away" \(got "camera"\)/);
    expect(errors).toMatch(/shot sh5: the script's shot size is medium so "camera" is "medium" \(got "wide"\)/);
  });
});

describe("applyScript", () => {
  it("every Lantern shot carries its scene's own words verbatim and the script's views/sizes", () => {
    const drifted = good.shots.map((s) => (s.id === "sh1" ? { ...s, facing: "camera" as const, camera: "close" as const } : s));
    const out = applyScript({ ...good, shots: drifted }, scenes);
    const by = new Map(out.shots.map((s) => [s.id, s]));
    expect(by.get("sh1")).toMatchObject({ facing: "away", camera: "wide", scriptText: scenes[0]!.text });
    for (const [id, i] of [["sh2", 1], ["sh3", 2], ["sh4", 3]] as const) expect(by.get(id)!.scriptText).toBe(scenes[i]!.text);
    expect(by.get("sh5")!.scriptText).toBe(scenes[4]!.parts[0]!.text);
    expect(by.get("sh5")!.scriptText).toContain("her face in profile, lit warm by the flame with a small smile");
    expect(by.get("sh7")!.scriptText).toBe(scenes[4]!.parts[1]!.text);
    expect(checkScriptFidelity(scenes, out)).toEqual([]);
  });
  it("a stone house filmed in one shot gets the whole scene text", () => {
    const one = good.shots.filter((s) => s.id !== "sh7");
    expect(applyScript({ ...good, shots: one }, scenes).shots.find((s) => s.id === "sh5")!.scriptText).toBe(scenes[4]!.text);
  });
});

describe("scripted durations and other formats", () => {
  const timed = "Scene 1: (4s) A man waits at a bus stop, seen from the side.\n\nScene 2: (6s) Close-up: the bus arrives.\n";
  it("Scene labels and (Ns) durations: kept exactly, split over a scene's shots", () => {
    const sc = parseScript(timed);
    expect(sc.map((s) => s.durationSec)).toEqual([4, 6]);
    expect(scriptedSeconds(sc)).toBe(10);
    expect(sc[1]!.parts[0]!.camera).toBe("close");
    const list = { shots: [
      { id: "a", order: 1, scene: 1, durationSec: 5 }, { id: "b", order: 2, scene: 2, durationSec: 5 },
    ] } as unknown as Pick<ShotList, "shots">;
    expect(applyScript(list, sc).shots.map((s) => s.durationSec)).toEqual([4, 6]);
  });
  it("plain paragraphs are scenes too; words like 'a wide river' or 'medium-sized' set no size", () => {
    const sc = parseScript("A girl walks along a wide river.\n\nShe finds a medium-sized stone and throws it.");
    expect(sc).toHaveLength(2);
    expect(sc.every((s) => !s.parts[0]!.camera)).toBe(true);
    expect(scriptedView("Wide shot, low angle, back to camera")).toEqual({ facing: "away", camera: "wide", angle: "low" });
  });
});

import { checkShotList as _csl } from "./shotList";
describe("a Script-mode plan never runs the lock checks (approve/edit/sync call checkShotList without options)", () => {
  it("locks are skipped when shots carry scriptText, kept otherwise", () => {
    const base = { title: "t", logline: "l", story: undefined, characters: [], subjects: [], locations: [], beats: [], realPeople: false, references: [],
      locks: [{ kind: "framing", text: "seen from behind" }] } as never;
    const shot = { id: "sh1", order: 1, firstFrame: "A man stands.", characterIds: [], subjectIds: [], locationId: null, motion: "live" };
    const errs = (extra: object) => _csl({ ...(base as object), shots: [{ ...shot, ...extra }] } as never).filter((e) => e.includes("copy those exact words"));
    expect(errs({ scriptText: "seen from behind" })).toEqual([]);
    expect(errs({}).length).toBe(1);
  });
});

describe("D9: script camera words -> Part 8 camera presets (DROP IN script lines)", () => {
  it("maps each line to its preset(s), compound moves and speed", () => {
    expect(scriptedMove("Crash zoom in.")).toEqual({ move: "crash_zoom_in" });
    expect(scriptedMove("Crash zoom out to the skyline.")).toEqual({ move: "crash_zoom_out" });
    expect(scriptedMove("Dolly zoom.")).toEqual({ move: "dolly_zoom" });
    expect(scriptedMove("Tilt up, speed ramp to slow motion.")).toEqual({ move: "tilt_up", speed: 0.5 });
    expect(scriptedMove("Push in, low angle, handheld.")).toEqual({ move: "push_in", move2: "handheld" });
    expect(scriptedMove("Whip pan to the girl.")).toEqual({ move: "whip_pan" });
    expect(scriptedMove("Crane down onto the plaza.")).toEqual({ move: "crane_down" });
    expect(scriptedMove("Crane up over the rooftops.")).toEqual({ move: "crane_up" });
    expect(scriptedMove("Pull out slowly.")).toEqual({ move: "pull_out" });
    expect(scriptedMove("Pan left across the market.")).toEqual({ move: "pan_left" });
    expect(scriptedMove("Pan right.")).toEqual({ move: "pan_right" });
    expect(scriptedMove("Tilt down to her shoes.")).toEqual({ move: "tilt_down" });
    expect(scriptedMove("The camera orbits her.")).toEqual({ move: "orbit" });
    expect(scriptedMove("FPV through the bus.")).toEqual({ move: "fpv" });
    expect(scriptedMove("Static shot, locked-off.")).toEqual({ move: "static" });
    expect(scriptedMove("Static shot. Crash zoom in.")).toEqual({ move: "crash_zoom_in" });
    expect(scriptedMove("Slow motion as the cup falls.")).toEqual({ speed: 0.5 });
    expect(scriptedMove("She walks to the bus stop.")).toEqual({});
  });
  it("applyScript puts the scripted moves and speed on spec.move/move2/speed; a card edit keeps the user's value", () => {
    const sc = parseScript("Scene 1: She steps off the bus. Crash zoom in.\n\nScene 2: Push in, low angle, handheld.\n\nScene 3: Tilt up, speed ramp to slow motion.\n\nScene 4: She waits.\n");
    const list = { shots: [
      { id: "a", order: 1, scene: 1, durationSec: 4, spec: { move: "pan_left", move2: "handheld" } },
      { id: "b", order: 2, scene: 2, durationSec: 4 },
      { id: "c", order: 3, scene: 3, durationSec: 4, spec: { move: "orbit", userFields: ["move"] } },
      { id: "d", order: 4, scene: 4, durationSec: 4, spec: { move: "pan_right" } },
    ] } as unknown as Pick<ShotList, "shots">;
    const out = applyScript(list, sc).shots.map((s) => s.spec);
    expect(out[0]).toEqual({ move: "crash_zoom_in" });
    expect(out[1]).toEqual({ move: "push_in", move2: "handheld" });
    expect(out[2]).toEqual({ move: "orbit", userFields: ["move"], speed: 0.5 });
    expect(out[3]).toEqual({ move: "pan_right" });
  });
  it("scripted big moves are the user's choice: camera restraint never asks the planner to change them", () => {
    const sc = parseScript("Scene 1: Crash zoom in.\n\nScene 2: Dolly zoom.\n");
    const list = { shots: [
      { id: "a", order: 1, scene: 1, durationSec: 3, characterIds: [], firstFrame: "x", action: "y", camera: "wide" },
      { id: "b", order: 2, scene: 2, durationSec: 3, characterIds: [], firstFrame: "x", action: "y", camera: "wide" },
    ] } as unknown as ShotList;
    expect(checkCameraMoves(applyScript(list, sc))).toEqual([]);
    expect(checkCameraMoves({ ...list, shots: list.shots.map((s, i) => ({ ...s, spec: { move: i ? "dolly_zoom" : "crash_zoom_in" } })) } as never)).toHaveLength(1);
  });
});

import { applyScript as _apply, fillMissingScenes as _fill, parseScript as _parse } from "./scriptMode";
import { checkAnimalContact as _contact, normalizeShotListJson as _norm } from "./shotList";
describe("2026-11-23 plan-failure fixes (THE KEY)", () => {
  const scenes = _parse("EXT. A - DUSK (3s). She runs.\n\nEXT. B - DUSK (3s). She stops.");
  const shot = (id: string, order: number, scene?: number) => ({ id, order, action: "x", firstFrame: "x", characterIds: [], subjectIds: [], locationId: null, ...(scene ? { scene } : {}) });
  it("missing scene numbers are filled from the order when there is one shot per scene", () => {
    const out = _fill({ shots: [shot("a", 1), shot("b", 2)] } as never, scenes);
    expect((out as any).shots.map((s: any) => s.scene)).toEqual([1, 2]);
  });
  it("more shots than parts on a scene never throws", () => {
    expect(() => _apply({ shots: [shot("a", 1, 1), shot("b", 2, 1), shot("c", 3, 2)] } as never, scenes)).not.toThrow();
  });
  it("more than 12 locks are cut to 12; 'slowly' is stripped from a first frame", () => {
    const j = _norm({ locks: Array.from({ length: 15 }, (_, i) => ({ kind: "framing", text: `t${i}` })), shots: [{ firstFrame: "She slowly turns." }] }) as any;
    expect(j.locks).toHaveLength(12);
    expect(j.shots[0].firstFrame).toBe("She turns.");
  });
  it("a reflection or a creature in the sky is not body contact", () => {
    const list = { characters: [{ id: "c1", name: "Her" }], subjects: [{ id: "s1", kind: "animal", name: "Manta" }], shots: [{ id: "sh6", order: 1, characterIds: ["c1"], subjectIds: ["s1"], action: "She runs, the manta's reflection gliding alongside her." }] };
    expect(_contact(list as never)).toEqual([]);
  });
});
