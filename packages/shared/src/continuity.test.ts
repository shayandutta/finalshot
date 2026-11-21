import { describe, expect, it } from "vitest";
import { checkContinuityReply, scoreShot, type ContinuityReply } from "./continuity";

const yes = (reason: string) => ({ answer: "yes" as const, reason });
const r = (over: Partial<ContinuityReply> = {}): ContinuityReply => ({
  medium: "photograph", mediumConsistent: true, people: 1, samePersonRepeated: false, interior: false,
  checks: {
    photograph: yes("real skin and light"), peopleCount: yes("one person as planned"), cameraSize: { answer: "n/a", reason: "no plan" }, pose: { answer: "n/a", reason: "no plan" },
    action: { answer: "n/a", reason: "no plan" }, setting: yes("same cliff"), identity: yes("same face"), outfit: yes("same jacket"), anatomy: yes("hands correct"),
  },
  reason: "consistent", ...over,
});

describe("scoreShot (judge v3: yes/no checks)", () => {
  const no = (check: string, reason: string) => ({ [check]: { answer: "no" as const, reason } });
  it("green only when every applicable check is yes (n/a doesn't count)", () => {
    expect(scoreShot(r()).score).toBe("green");
  });

  it("amber on a soft no, naming the check and its reason", () => {
    const v = scoreShot(r({ checks: { ...r().checks, ...no("outfit", "jacket colour shifts") } }));
    expect(v.score).toBe("amber");
    expect(v.reason).toBe("outfit: jacket colour shifts");
    expect(v.outfitMatches).toBe(false);
  });

  it("red on a hard fail: wrong people count, the same person repeated", () => {
    expect(scoreShot(r({ checks: { ...r().checks, ...no("peopleCount", "three copies of one man") } })).score).toBe("red");
    expect(scoreShot(r({ samePersonRepeated: true })).score).toBe("red");
  });

  it("photographic look: anything that is not a photograph is red", () => {
    const v = scoreShot(r({ medium: "anime" }));
    expect(v.score).toBe("red");
    expect(v.reason).toMatch(/looks like anime, not a photograph/);
    expect(scoreShot(r({ medium: "3d_render" })).score).toBe("red");
    expect(scoreShot(r({ medium: "anime" }), { photographic: false }).score).toBe("green"); // animated looks allowed later (Q4)
  });

  it("a frame drawn in another style mid-shot is red", () => {
    expect(scoreShot(r({ mediumConsistent: false })).score).toBe("red");
  });

  it("shot match = camera size AND action yes; old badge fields derived", () => {
    const planned = r({ checks: { ...r().checks, cameraSize: { answer: "yes", reason: "wide as planned" }, action: { answer: "no", reason: "faces the camera, plan says facing away" } } });
    const v = scoreShot(planned);
    expect(v.shotMatch).toBe(false);
    expect(v.score).toBe("amber");
    expect(v.sameFace).toBe(10);
    expect(v.criteria.identity).toBe(10);
  });
});

describe("checkContinuityReply", () => {
  it("rejects reasons longer than 15 words", () => {
    const long = "one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen";
    expect(checkContinuityReply(r({ reason: long }))).toHaveLength(1);
    expect(checkContinuityReply(r())).toEqual([]);
  });
});

describe("judge v3: pose and accessories (identity drift until A5)", () => {
  it("a missing named accessory is amber and blocks the keyframe (regenerate)", async () => {
    const { keyframeGateProblems } = await import("./continuity");
    const v = scoreShot(r({ accessories: [{ item: "Leo: wire-rimmed glasses", answer: "no", reason: "no glasses on his face" }] }));
    expect(v.score).toBe("amber");
    expect(keyframeGateProblems(v, 1)).toEqual(["accessory missing: Leo: wire-rimmed glasses"]);
  });
  it("a pose that doesn't match the plan blocks the keyframe", async () => {
    const { keyframeGateProblems } = await import("./continuity");
    const v = scoreShot(r({ checks: { ...r().checks, pose: { answer: "no", reason: "faces the camera, plan says seen from behind" } } }));
    expect(keyframeGateProblems(v, 1)).toEqual(["pose doesn't match the plan: faces the camera, plan says seen from behind"]);
  });
});

describe("judge v8: framing, emotion, surface; crowded places", () => {
  it("framing / emotion / surface 'no' is amber and regenerates", async () => {
    const { keyframeGateProblems } = await import("./continuity");
    for (const c of ["framing", "emotion", "surface"] as const) {
      const v = scoreShot(r({ checks: { ...r().checks, [c]: { answer: "no", reason: "x" } } }));
      expect(v.score).toBe("amber");
      expect(keyframeGateProblems(v, 1)).toEqual([`${c} doesn't match the plan: x`]);
    }
  });
  it("in a crowded place bystanders don't fail the people count; the main-people answer does", async () => {
    const { keyframeGateProblems } = await import("./continuity");
    const v = scoreShot(r({ people: 9 }));
    expect(keyframeGateProblems(v, 2, { crowd: true })).toEqual([]);
    expect(keyframeGateProblems(v, 2)[0]).toMatch(/9 people in frame, 2 planned/);
    const wrong = scoreShot(r({ people: 9, checks: { ...r().checks, peopleCount: { answer: "no", reason: "only one main person" } } }));
    expect(keyframeGateProblems(wrong, 2, { crowd: true })[0]).toMatch(/main people: only one main person/);
  });
});

describe("A3 notes: gaze and props", () => {
  it("gaze / props 'no' is amber (soft) and regenerates", async () => {
    const { keyframeGateProblems } = await import("./continuity");
    for (const c of ["gaze", "props"] as const) {
      const v = scoreShot(r({ checks: { ...r().checks, [c]: { answer: "no", reason: "x" } } }));
      expect(v.score).toBe("amber");
      expect(keyframeGateProblems(v, 1)).toEqual([`${c} doesn't match the plan: x`]);
    }
  });
  it("a look into the camera only when the shot asks for it", async () => {
    const { asksForCameraLook } = await import("./continuity");
    expect(asksForCameraLook("She turns and looks straight into the camera, smiling")).toBe(true);
    expect(asksForCameraLook("He stares at the lens")).toBe(true);
    expect(asksForCameraLook("Medium shot, he speaks to camera")).toBe(true);
    expect(asksForCameraLook("He looks at the paratha on the plate")).toBe(false);
    expect(asksForCameraLook("Close-up, facing the camera, eyes on the letter")).toBe(false);
  });
});
