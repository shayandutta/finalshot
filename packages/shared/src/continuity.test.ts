import { describe, expect, it } from "vitest";
import { checkContinuityReply, CutReplySchema, cutsSummary, cutVerdict, scoreShot, type ContinuityReply } from "./continuity";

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

describe("editor pass: cut continuity (§8)", () => {
  const yes = { answer: "yes" as const, reason: "same" };
  it("a cut is continuous when no check is 'no' (n/a does not fail it)", () => {
    const v = cutVerdict("s1", "s2", CutReplySchema.parse({ person: yes, place: yes, light: { answer: "n/a", reason: "night to night" }, direction: yes, reason: "flows" }));
    expect(v.continuous).toBe(true);
    expect(v.problems).toEqual([]);
  });
  it("each 'no' is a named problem, and the summary counts k/n", () => {
    const bad = cutVerdict("s2", "s3", { person: yes, place: yes, light: { answer: "no", reason: "dawn became noon" }, direction: { answer: "no", reason: "walks left, then right" }, reason: "jumps" });
    expect(bad.continuous).toBe(false);
    expect(bad.problems).toEqual(["light: dawn became noon", "direction: walks left, then right"]);
    const ok = cutVerdict("s1", "s2", { person: yes, place: yes, light: yes, direction: yes, reason: "ok" });
    expect(cutsSummary([ok, bad])).toEqual({ passed: 1, total: 2, label: "cuts continuous: 1/2" });
  });
  it("the reply schema rejects a missing check", () => {
    expect(CutReplySchema.safeParse({ person: yes, place: yes, light: yes, reason: "x" }).success).toBe(false);
  });
});

describe("judge v14: hero objects are counted like people", () => {
  const door = (count: number) => ({ item: "Red Door", count, reason: count === 2 ? "a second red door on the right" : "one red door" });
  it("one of each planned object passes", async () => {
    const { keyframeGateProblems } = await import("./continuity");
    const v = scoreShot(r({ objects: [door(1)] }));
    expect(v.score).toBe("green");
    expect(v.objects).toEqual([door(1)]);
    expect(keyframeGateProblems(v, 1)).toEqual([]);
  });
  it("a copied hero object (two doors) is red and a hard gate problem, like a copied person", async () => {
    const { keyframeGateProblems } = await import("./continuity");
    const v = scoreShot(r({ objects: [door(2)] }));
    expect(v.score).toBe("red");
    expect(v.reason).toMatch(/2 × Red Door in frame, 1 planned/);
    expect(keyframeGateProblems(v, 1)).toEqual(["2 × Red Door in frame, 1 planned (a second red door on the right)"]);
  });
  it("a planned object missing from the frame is amber and a soft problem", async () => {
    const { keyframeGateProblems } = await import("./continuity");
    const v = scoreShot(r({ objects: [{ item: "Red Door", count: 0, reason: "no door visible" }] }));
    expect(v.score).toBe("amber");
    expect(keyframeGateProblems(v, 1)).toEqual(["prop missing: Red Door (no door visible)"]);
  });
  it("references are not counted (no objects asked) and the reply schema accepts the field", async () => {
    const { ContinuityReplySchema, isPropKind, objectCountProblems } = await import("./continuity");
    expect(ContinuityReplySchema.safeParse(r({ objects: [door(2)] })).success).toBe(true);
    expect(ContinuityReplySchema.safeParse(r()).success).toBe(true);
    expect(objectCountProblems(undefined)).toEqual({ hard: [], soft: [] });
    expect(["object", "product", "vehicle"].every(isPropKind)).toBe(true);
    expect(isPropKind("person") || isPropKind("animal") || isPropKind(undefined)).toBe(false);
  });
  it("gaze, sameLight and onePlace 'no' on a keyframe stay soft problems (regenerate)", async () => {
    const { keyframeGateProblems } = await import("./continuity");
    for (const c of ["gaze", "sameLight", "onePlace"] as const) {
      const v = scoreShot(r({ checks: { ...r().checks, [c]: { answer: "no", reason: "x" } } }));
      expect(v.score).toBe("amber");
      expect(keyframeGateProblems(v, 1)).toEqual([`${c} doesn't match the plan: x`]);
    }
  });
});

describe("judge v16 (Desert Sunset): animals and body counts", () => {
  // generic names only: no regression-case animal in the unit tests either
  const body = (over: Partial<{ item: string; count: number; heads: number; bodies: number; legs: number; expectedLegs: number; whole: boolean }> = {}) =>
    ({ item: "Beast", count: 1, heads: 1, bodies: 1, legs: 4, expectedLegs: 4, whole: true, reason: "1 head, 1 body, 4 legs", ...over });
  it("a healthy animal passes; two heads, two bodies, an extra leg or a copy is a HARD fail", async () => {
    const { creatureProblems, keyframeGateProblems } = await import("./continuity");
    expect(creatureProblems([body()])).toEqual([]);
    expect(creatureProblems([body({ heads: 2 })])).toEqual(["animal Beast anatomy: 2 heads, 1 expected (1 head, 1 body, 4 legs)"]);
    expect(creatureProblems([body({ bodies: 2 })])[0]).toMatch(/^animal Beast anatomy: 2 bodies/);
    expect(creatureProblems([body({ legs: 5 })])[0]).toMatch(/^animal Beast anatomy: 5 legs, 4 expected/);
    expect(creatureProblems([body({ count: 2 })])[0]).toMatch(/^animal Beast copied: 2 in frame/);
    expect(creatureProblems([body({ count: 0 })])[0]).toMatch(/^animal Beast missing/);
    const v = scoreShot(r({ animals: 1, creatures: [body({ heads: 2 })] }));
    expect(v.score).toBe("red");
    expect(v.reason).toMatch(/2 heads/);
    expect(keyframeGateProblems(v, 1, { animals: { planned: 1 } })).toEqual(["animal Beast anatomy: 2 heads, 1 expected (1 head, 1 body, 4 legs)"]);
  });
  it("a leg or head out of frame is not a defect (close-up); extra ones always are", async () => {
    const { creatureProblems } = await import("./continuity");
    expect(creatureProblems([body({ legs: 2, whole: false })])).toEqual([]);
    expect(creatureProblems([body({ heads: 0, whole: false })])).toEqual([]);
    expect(creatureProblems([body({ legs: 3, whole: true })])).toHaveLength(1);
    expect(creatureProblems([body({ legs: 6, whole: false })])).toHaveLength(1);
    expect(creatureProblems([body({ heads: 2, whole: false })])).toHaveLength(1);
    expect(creatureProblems([body({ item: "Mara", legs: 2, expectedLegs: 2, heads: 2 })], "person")[0]).toMatch(/^person Mara anatomy: 2 heads/);
  });
  it("an animal the shot does not plan is a HARD fail (an empty landscape with an animal); a crowded place allows them", async () => {
    const { keyframeGateProblems, unplannedAnimalProblems } = await import("./continuity");
    expect(unplannedAnimalProblems(1, 0)).toEqual(["animal not planned: 1 animal in frame, 0 planned"]);
    expect(unplannedAnimalProblems(1, 1)).toEqual([]);
    expect(unplannedAnimalProblems(2, 1, 1)).toEqual([]); // a one-shot text subject may be an animal
    expect(unplannedAnimalProblems(undefined, 0)).toEqual([]);
    const v = scoreShot(r({ people: 0, animals: 1 }));
    expect(keyframeGateProblems(v, 0, { animals: { planned: 0 } })).toEqual(["animal not planned: 1 animal in frame, 0 planned"]);
    expect(keyframeGateProblems(v, 0, { animals: { planned: 0 }, crowd: true })).toEqual([]);
    expect(keyframeGateProblems(v, 0)).toEqual([]); // not asked (older callers)
  });
  it("an animal reference is judged on anatomy and backdrop (its anatomy 'no' was ignored before)", async () => {
    const { keyframeGateProblems } = await import("./continuity");
    const no = (reason: string) => ({ answer: "no" as const, reason });
    const v = scoreShot(r({ people: 0, checks: { ...r().checks, anatomy: no("two heads on one body") } }));
    expect(keyframeGateProblems({ ...v, score: "green" }, 0, { reference: "animal" })).toEqual(["anatomy doesn't match the plan: two heads on one body"]);
    const bg = scoreShot(r({ checks: { ...r().checks, backdrop: no("a second person behind her") } }));
    expect(keyframeGateProblems({ ...bg, score: "green" }, 1, { reference: "character" })).toEqual(["backdrop doesn't match the plan: a second person behind her"]);
  });
  it("the keyframe body count (one image, no plan) becomes the verdict's animals; a planned animal not seen is missing", async () => {
    const { BodyCountReplySchema, bodyCountFields, animalGateProblems } = await import("./continuity");
    const reply = BodyCountReplySchema.parse({ people: 1, animals: [{ kind: "beast", heads: 2, bodies: 1, legs: 4, expectedLegs: 4, whole: true, reason: "heads at both ends" }] });
    const fields = bodyCountFields(reply);
    expect(fields).toEqual({ animals: 1, creatures: [{ item: "beast", count: 1, heads: 2, bodies: 1, legs: 4, expectedLegs: 4, whole: true, reason: "heads at both ends" }] });
    expect(animalGateProblems(fields, { animals: { planned: 1 } })).toEqual(["animal beast anatomy: 2 heads, 1 expected (heads at both ends)"]);
    expect(animalGateProblems(bodyCountFields({ people: 0, animals: [] }), { animals: { planned: 1 } })).toEqual(["animal missing: 0 in frame, 1 planned"]);
    expect(BodyCountReplySchema.safeParse({ people: 0, animals: [] }).success).toBe(true);
  });
  it("the reply schema takes animals and creatures (both optional, so older cached replies still parse)", async () => {
    const { ContinuityReplySchema } = await import("./continuity");
    expect(ContinuityReplySchema.safeParse(r()).success).toBe(true);
    expect(ContinuityReplySchema.safeParse(r({ animals: 1, creatures: [body()] })).success).toBe(true);
    expect(ContinuityReplySchema.safeParse(r({ creatures: [{ ...body(), heads: -1 }] })).success).toBe(false);
  });
});

describe("B3 identity lock (judge v24): main person vs the character sheet", () => {
  it("one entry per person: views of one person count once, animals/props and sheets without an image are skipped", async () => {
    const { identityLockFor } = await import("./continuity");
    const desc = "Mira, 30s, short black bob, round glasses. Outfit: green raincoat";
    expect(identityLockFor([
      { params: { description: desc, kind: "person" }, image: 1 },
      { params: { description: desc }, image: 1 }, // side view, same person
      { params: { description: "A grey camel", kind: "animal" }, image: 1 },
      { params: { description: "Arjun, 60s", kind: "person" } }, // no image yet
    ])).toEqual(["Mira, 30s, short black bob, round glasses"]);
  });

  it("a different person is red (retake / redo); a slight drift is amber; none is green", async () => {
    const { identityDriftProblems } = await import("./continuity");
    const diff = scoreShot(r({ identityDrift: [{ item: "Mira", drift: "different", reason: "another face, long blond hair" }] }));
    expect(diff.score).toBe("red");
    expect(diff.reason).toMatch(/^identity drift: Mira is a different person/);
    expect(diff.criteria.identity).toBe(0);
    expect(scoreShot(r({ identityDrift: [{ item: "Mira", drift: "slight", reason: "hair longer" }] })).score).toBe("amber");
    expect(scoreShot(r({ identityDrift: [{ item: "Mira", drift: "none", reason: "same face" }] })).score).toBe("green");
    expect(identityDriftProblems([{ item: "Mira", drift: "slight", reason: "older" }]).soft[0]).toMatch(/^identity doesn't match the plan/);
  });

  it("keyframe gate: different = hard problem, slight = soft (regenerate), references are not judged on it", async () => {
    const { keyframeGateProblems } = await import("./continuity");
    const v = (drift: "slight" | "different") => scoreShot(r({ identityDrift: [{ item: "Mira", drift, reason: "jaw" }] }));
    expect(keyframeGateProblems(v("different"), 1)).toContain("identity drift: Mira is a different person from the character sheet (jaw)");
    expect(keyframeGateProblems(v("slight"), 1)).toEqual(["identity doesn't match the plan: Mira drifts from the character sheet (jaw)"]);
    expect(keyframeGateProblems(v("different"), 1, { reference: "character" }).some((p) => p.startsWith("identity drift"))).toBe(false);
  });
});
