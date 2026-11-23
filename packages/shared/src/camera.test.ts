import { describe, expect, it } from "vitest";
import { ShotListSchema } from "./shotList";
import { BIG_MOVES, CAMERA_LIBRARY, CAMERA_PRESETS, cameraSplit, checkCameraMoves, checkSocial, compoundProblem, generationCamera, premiumRoute, resolveSpec, scriptedMove, INTENSITY_WORDS, intensityOf, VEO_MOVE, WAN_CAM_MOVES, WAN_MOVE } from "./shotSpec";
import { compileVeoPrompt, compileVideoPrompt } from "./compilePrompt";

/** Part 8 kinetic camera library (constructed fixtures, no LLM). */
const plan = (specs: Record<string, unknown>[], extra: Record<string, unknown> = {}, sec = 5) => ShotListSchema.parse({
  title: "Camera", characters: [], subjects: [],
  locations: [{ id: "l1", name: "Harbour", description: "A stone harbour wall." }],
  shots: specs.map((spec, i) => ({ id: `s${i + 1}`, order: i + 1, characterIds: [], locationId: "l1", camera: "wide", firstFrame: `Boats at the wall ${i}.`, action: "Waves roll in.", durationSec: sec, spec })),
  ...extra,
});

describe("Part 8: the preset library", () => {
  it("every preset declares an engine and Wan words; the Part B wording is unchanged (old plans keep their prompts)", () => {
    for (const p of CAMERA_PRESETS) { expect(["POST", "WAN_CAM", "PREMIUM"]).toContain(CAMERA_LIBRARY[p].engine); expect(WAN_MOVE[p].length).toBeGreaterThan(10); }
    expect(WAN_MOVE.static).toBe("Static locked-off camera on a tripod, the frame does not move");
    expect(WAN_MOVE.handheld).toBe("Handheld camera with a slight natural sway");
    expect(WAN_MOVE.orbit).toBe("The camera orbits slowly around the subject");
    expect(BIG_MOVES).toEqual(["fpv", "crash_zoom_in", "crash_zoom_out", "dolly_zoom", "bullet_time"]);
    expect(CAMERA_LIBRARY.crash_zoom_in.engine).toBe("POST");
    expect(CAMERA_LIBRARY.crane_down.engine).toBe("WAN_CAM");
    expect(CAMERA_LIBRARY.fpv.engine).toBe("PREMIUM");
  });
  it("a POST move alone is generated with its base words; a compound generates the camera move", () => {
    expect(cameraSplit({ move: "crash_zoom_in" })).toEqual({ generate: "static", post: ["crash_zoom_in"] });
    expect(cameraSplit({ move: "dolly_zoom" })).toEqual({ generate: "push_in", post: ["dolly_zoom"] });
    expect(cameraSplit({ move: "push_in", move2: "crash_zoom_in" })).toEqual({ generate: "push_in", post: ["crash_zoom_in"] });
    const l = plan([{ move: "push_in", move2: "crash_zoom_in" }]);
    expect(compileVideoPrompt(resolveSpec(l, l.shots[0]!))).toMatch(/^Camera: The camera pushes in slowly and steadily toward the subject\./);
    const z = plan([{ move: "crash_zoom_out" }]);
    expect(compileVideoPrompt(resolveSpec(z, z.shots[0]!))).toMatch(/^Camera: Static locked-off camera/);
  });
  it("WAN_CAM: camera control only with WAN_CAM_ENABLED=1 and a pose code (not static); otherwise the words", () => {
    expect(generationCamera({ move: "push_in" }, {})).toEqual({ mode: "words", preset: "push_in", words: WAN_MOVE.push_in });
    expect(generationCamera({ move: "push_in", move2: "crash_zoom_in" }, { WAN_CAM_ENABLED: "1" })).toEqual({ mode: "camera_control", preset: "push_in", code: "Zoom_In" });
    expect(generationCamera({ move: "head_tracking" }, { WAN_CAM_ENABLED: "1" })).toMatchObject({ mode: "words" });
    expect(generationCamera({ move: "static" }, { WAN_CAM_ENABLED: "1" })).toMatchObject({ mode: "words" });
    expect(generationCamera({ move: "crane_down" }, { WAN_CAM_ENABLED: "1" })).toEqual({ mode: "camera_control", preset: "crane_down", code: "Pan_Down" });
    expect([...WAN_CAM_MOVES].sort()).toEqual(["crane_down", "crane_up", "pan_left", "pan_right", "pull_out", "push_in", "tilt_down", "tilt_up"]);
  });
  it("PREMIUM: hero only, PREMIUM_CAMERA=1 and an approved price; else Wan words with the reason", () => {
    expect(premiumRoute({ move: "fpv" }, { env: { PREMIUM_CAMERA: "1" }, approved: true })).toMatchObject({ route: "wan", reason: expect.stringMatching(/hero shot only/) });
    expect(premiumRoute({ move: "fpv", hero: true }, { env: {}, approved: true })).toMatchObject({ route: "wan", reason: expect.stringMatching(/off/) });
    expect(premiumRoute({ move: "fpv", hero: true }, { env: { PREMIUM_CAMERA: "1" } })).toMatchObject({ route: "wan", reason: expect.stringMatching(/approved price/) });
    expect(premiumRoute({ move: "fpv", hero: true }, { env: { PREMIUM_CAMERA: "1" }, approved: true })).toEqual({ route: "premium", preset: "fpv" });
    expect(premiumRoute({ move: "push_in" }, { env: {} })).toEqual({ route: "wan" });
  });
});

describe("Part 8: compound moves and restraint", () => {
  it("compound = one generation move + one editor move, never two big ones", () => {
    expect(compoundProblem("push_in", "crash_zoom_in")).toBeNull();
    expect(compoundProblem("pan_left", "handheld")).toBeNull();
    expect(compoundProblem("push_in", "pan_left")).toMatch(/two generation moves/);
    expect(compoundProblem("crash_zoom_in", "handheld")).toMatch(/two editor/);
    expect(compoundProblem("fpv", "crash_zoom_in")).toMatch(/two big moves/);
    expect(compoundProblem("static", "crash_zoom_in")).toMatch(/static/);
    expect(checkCameraMoves(plan([{ move: "push_in", move2: "tilt_up" }]))).toEqual([expect.stringMatching(/remove "spec.move2"/)]);
  });
  it("one big move per 10 s, at least 10 s apart; a card edit is never reported", () => {
    // 4 shots x 5 s = 20 s: 2 allowed, but s1 and s2 are only 5 s apart
    expect(checkCameraMoves(plan([{ move: "crash_zoom_in" }, { move: "dolly_zoom" }, {}, {}]))).toEqual([expect.stringMatching(/5 s apart/)]);
    expect(checkCameraMoves(plan([{ move: "crash_zoom_in" }, {}, { move: "dolly_zoom" }, {}]))).toEqual([]);
    expect(checkCameraMoves(plan([{ move: "crash_zoom_in" }, {}, { move: "push_in", move2: "dolly_zoom" }, { move: "fpv" }]))).toEqual([expect.stringMatching(/3 big camera moves .* at most 2/)]);
    expect(checkCameraMoves(plan([{ move: "crash_zoom_in", userFields: ["move"] }, { move: "dolly_zoom", userFields: ["move"] }, {}, {}]))).toEqual([]);
  });
  it("is part of the planner's continuity checks", async () => {
    const { checkContinuity } = await import("./shotList");
    expect(checkContinuity(plan([{ move: "crash_zoom_in", third: "left" }, { move: "crash_zoom_out", third: "right" }]))).toEqual(expect.arrayContaining([expect.stringMatching(/big camera moves/)]));
  });
});

describe("Part 8: social format", () => {
  it("needs a hook in the first 2 s (shot 1 cut to <= 2 s or a cold open), overlays on real shots, <= 35 s", () => {
    expect(checkSocial(plan([{}, {}], { style: "social" }))).toEqual([expect.stringMatching(/hook the viewer/)]);
    expect(checkSocial(plan([{ cutSec: 1.5 }, {}], { style: "social" }))).toEqual([]);
    expect(checkSocial(plan([{}, {}], { style: "social", coldOpen: { shotId: "s2" } }))).toEqual([]);
    expect(checkSocial(plan([{ cutSec: 1 }, {}], { style: "social", overlays: [{ shotId: "s9", text: "Wait for it" }] }))).toEqual([expect.stringMatching(/not a shot id/)]);
    expect(checkSocial(plan(Array.from({ length: 8 }, (_, i) => (i ? {} : { cutSec: 2 })), { style: "social" }))).toEqual([expect.stringMatching(/37 s; at most 35/)]);
    expect(checkSocial(plan(Array.from({ length: 8 }, () => ({})), { style: "social" }), { durations: false })).toHaveLength(1);
    expect(checkSocial(plan([{}, {}]))).toEqual([]);
  });
});

describe("Part 8: social session settings", () => {
  it("the social style makes the film vertical and at most 35 s; other styles are untouched", async () => {
    const { withFormat, SessionCreateBody } = await import("./agent");
    expect(withFormat({ aspect: "16:9", durationSec: 60, style: "social" })).toEqual({ aspect: "9:16", durationSec: 35, style: "social" });
    expect(withFormat({ aspect: "16:9", durationSec: 30, style: "social" })).toMatchObject({ aspect: "9:16", durationSec: 30 });
    expect(withFormat({ aspect: "16:9", durationSec: 60, style: "calm_wide" })).toMatchObject({ aspect: "16:9", durationSec: 60 });
    expect(SessionCreateBody.parse({ text: "a ferry", style: "social" }).style).toBe("social");
  });
});

describe("A1: Veo camera phrases", () => {
  it("every preset has a Veo phrase; POST moves are generated with their base move's phrase; the user's words win", () => {
    for (const p of CAMERA_PRESETS) expect(VEO_MOVE[p].length).toBeGreaterThan(10);
    const l = plan([{ move: "push_in" }, { move: "crash_zoom_in" }, { move: "orbit" }, { move: "dolly_zoom" }]);
    const veo = l.shots.map((s) => compileVeoPrompt(resolveSpec(l, s)));
    expect(veo[0]).toContain(`Camera: ${VEO_MOVE.push_in}.`);
    expect(veo[1]).toContain(`Camera: ${VEO_MOVE.static}.`);
    expect(veo[2]).toContain(`Camera: ${VEO_MOVE.orbit}.`);
    expect(veo[3]).toContain(`Camera: ${VEO_MOVE.push_in}.`);
  });
});


describe("C7: action intensity", () => {
  it("is derived from the action words: fast verbs, a slow adverb wins, brisk verbs, else calm", () => {
    expect(intensityOf("She sprints down the stairs and leaps onto the bus.")).toBe("fast");
    expect(intensityOf("The skater drops in and carves the bowl.")).toBe("fast");
    expect(intensityOf("He walks to the kiosk.")).toBe("brisk");
    expect(intensityOf("The fan spins slowly.")).toBe("calm");
    expect(intensityOf("She waits at the stop, breathing.")).toBe("calm");
    expect(intensityOf("Crash zoom in on her face.")).toBe("calm");
  });
  it("compiles into the Wan and Veo prompts; an edit on the card wins", () => {
    const l = plan([{}, { intensity: "calm", userFields: ["intensity"] }]);
    const shots = l.shots.map((s) => ({ ...s, action: "She sprints across the plaza." }));
    const fast = resolveSpec({ ...l, shots }, shots[0]!);
    expect(fast.intensity).toBe("fast");
    expect(compileVideoPrompt(fast)).toContain(`${INTENSITY_WORDS.fast}.`);
    expect(compileVideoPrompt(fast)).toContain("motion blur on fast-moving parts");
    expect(compileVeoPrompt(fast)).toContain(`${INTENSITY_WORDS.fast}.`);
    const edited = resolveSpec({ ...l, shots }, shots[1]!);
    expect(edited.intensity).toBe("calm");
    expect(edited.sources.intensity).toBe("user");
    expect(compileVeoPrompt(edited)).toContain("Slow, gentle");
  });
});

describe("batch 2: action tracking presets", () => {
  it("track_behind / track_beside / track_front: Veo-made (PREMIUM engine), Wan words as the fallback, read from script words", () => {
    for (const p of ["track_behind", "track_beside", "track_front"] as const) {
      expect(CAMERA_LIBRARY[p].engine).toBe("PREMIUM");
      expect(WAN_MOVE[p]).toMatch(/handheld energy, people passing close to the lens/);
      expect(VEO_MOVE[p]).toMatch(/running speed when they run\), handheld energy, foreground people passing close to the lens/);
      expect(WAN_CAM_MOVES).not.toContain(p);
    }
    expect(scriptedMove("The camera follows her from behind as she runs.").move).toBe("track_behind");
    expect(scriptedMove("The camera leads in front of him as he pushes through.").move).toBe("track_front");
    expect(scriptedMove("Tracking beside her as she runs.").move).toBe("track_beside");
    expect(scriptedMove("A tracking shot alongside her.").move).toBe("tracking");
  });
});
