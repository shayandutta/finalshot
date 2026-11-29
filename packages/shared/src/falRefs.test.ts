import { describe, expect, it } from "vitest";
import { chainDecision, refMediaFor, refVideoSecOf, refVideoSegments, refVideoSize, shotUserRefs } from "./falRefs";
import { parseParams } from "./nodeTypes";
import { ShotListSchema, type ShotList } from "./shotList";

const looks = { face: "f", hair: "h", build: "b", outfit: "o", footwear: "w" };
const plan = (shots: Partial<ShotList["shots"][number]>[], extra: Partial<ShotList> = {}): ShotList => ShotListSchema.parse({
  title: "T", characters: [{ id: "c1", name: "Mira", description: "A woman.", appearance: looks }], subjects: [],
  locations: [{ id: "l1", name: "Room", description: "A room." }, { id: "l2", name: "Street", description: "A street." }],
  beats: [{ id: "b1", kind: "hook", text: "x", importance: 1 }],
  shots: shots.map((s, i) => ({ id: `s${i + 1}`, order: i + 1, beatId: "b1", characterIds: ["c1"], locationId: "l1", camera: "medium", firstFrame: "Mira.", action: "She walks.", durationSec: 4, ...s })),
  ...extra,
});

describe("refVideoSegments", () => {
  it("maps shot i to reference shot at(i) and widens short segments to fal's 2 s floor", () => {
    const segs = refVideoSegments(["a", "b", "c"], [{ start: 0, end: 3 }, { start: 3, end: 3.5 }, { start: 3.5, end: 30 }], 30);
    expect(segs).toEqual([{ shotId: "a", inSec: 0, outSec: 3 }, { shotId: "b", inSec: 3, outSec: 5 }, { shotId: "c", inSec: 3.5, outSec: 18.5 }]);
  });
});

describe("refMediaFor", () => {
  const refVideo = { assetId: "v1", role: "motion" as const, segments: [{ shotId: "s1", inSec: 1, outSec: 4 }] };
  it("only for a model that takes references, and only for shots that have one", () => {
    const p = plan([{}, {}], { refVideo });
    expect(refMediaFor(p, "s1", false)).toBeUndefined();
    expect(refMediaFor(p, "s2", true)).toBeUndefined();
    expect(refMediaFor(p, "s1", true)).toEqual({ videos: [{ assetId: "v1", role: "motion", inSec: 1, outSec: 4 }] });
  });
  it("a speaking shot sends its slice of the user's recording as audio", () => {
    const p = plan([{ spec: { speech: { assetId: "a1", inSec: 2, outSec: 5 } } as never }]);
    expect(refMediaFor(p, "s1", true)).toEqual({ audios: [{ assetId: "a1", inSec: 2, outSec: 5 }] });
  });
  it("prices planned seconds, the uploaded length once known", () => {
    expect(refVideoSecOf({})).toBe(0);
    expect(refVideoSecOf({ refMedia: { videos: [{ assetId: "v", role: "motion", inSec: 1, outSec: 4 }] } })).toBe(3);
    expect(refVideoSecOf({ refMedia: { videos: [{ assetId: "v", role: "motion", inSec: 0, outSec: 40 }] } })).toBe(15);
    expect(refVideoSecOf({ refVideoUrls: ["u"], refVideoSec: 6.5 })).toBe(6.5);
    // planned, but nothing was sent at job time (no consent): $0 for reference seconds
    expect(refVideoSecOf({ refVideoUrls: [], refMedia: { videos: [{ assetId: "v", role: "motion", inSec: 1, outSec: 4 }] } })).toBe(0);
  });
});

describe("refVideoSize", () => {
  it("fits fal's ~480p..~720p pixel window, even sides, aspect kept", () => {
    expect(refVideoSize(1920, 1080)).toEqual({ width: 1280, height: 720 });
    expect(refVideoSize(1080, 1920)).toEqual({ width: 720, height: 1280 });
    expect(refVideoSize(960, 540)).toEqual({ width: 960, height: 540 });
    const small = refVideoSize(320, 240);
    expect(small.width * small.height).toBeGreaterThanOrEqual(640 * 640);
  });
});

describe("chainDecision", () => {
  it("chains only a continuing shot in the same place, without a time jump or a planned transition", () => {
    expect(chainDecision(plan([{}, { continues: true }]), "s2")).toEqual({ prevId: "s1", sameSetup: true });
    expect(chainDecision(plan([{}, { continues: true, camera: "close" }]), "s2")).toEqual({ prevId: "s1", sameSetup: false });
    expect(chainDecision(plan([{}, {}]), "s2")).toMatchObject({ reason: expect.stringMatching(/does not say this shot continues/) });
    expect(chainDecision(plan([{}, { continues: true, timePasses: true }]), "s2")).toMatchObject({ reason: expect.stringMatching(/time passes/) });
    expect(chainDecision(plan([{ spec: { transitionOut: "morph" } as never }, { continues: true }]), "s2")).toMatchObject({ reason: expect.stringMatching(/deliberate change/) });
    expect(chainDecision(plan([{}]), "s1")).toEqual({ reason: "first shot" });
  });
  it("never across places (the schema refuses continues across places; the rule holds anyway)", () => {
    const p = plan([{}, {}]);
    const moved = { ...p, shots: p.shots.map((s) => (s.id === "s2" ? { ...s, continues: true, locationId: "l2" } : s)) };
    expect(chainDecision(moved, "s2")).toMatchObject({ reason: "another place" });
  });
});

describe("shot_video params schema", () => {
  it("keeps speech and refMedia (a fresh build used to strip speech)", () => {
    const p = parseParams("shot_video", { motionPrompt: "x", durationSec: 4, speech: { assetId: "a", inSec: 0, outSec: 2, source: "shot" }, refMedia: { videos: [{ assetId: "v", role: "motion", inSec: 0, outSec: 3 }] } });
    expect(p.speech).toEqual({ assetId: "a", inSec: 0, outSec: 2, source: "shot" });
    expect(p.refMedia).toBeDefined();
    expect(parseParams("shot_keyframe", { action: "x", camera: "wide", speaking: true }).speaking).toBe(true);
  });
});

describe("shotUserRefs (H3 route: references -> H3 Max r2v)", () => {
  const ref = (role: "character" | "subject" | "location" | "style", targetId?: string) => ({ assetId: `a-${role}`, assetKey: `k-${role}`, role, ...(targetId ? { targetId } : {}) });
  it("counts the user's photos / Library @mentions bound to someone or something in THIS shot, and a motion video segment", () => {
    const p = plan([{}, { characterIds: [], locationId: "l2" }, { characterIds: [], subjectIds: ["x1"] }], {
      subjects: [{ id: "x1", name: "Bottle", kind: "product", description: "A bottle." }] as never,
      references: [ref("character", "c1"), ref("subject", "x1"), ref("location", "l2"), ref("style")],
      refVideo: { assetId: "v1", role: "motion", segments: [{ shotId: "s1", inSec: 0, outSec: 3 }] },
    });
    expect(shotUserRefs(p, "s1")).toEqual(["person", "video"]);
    expect(shotUserRefs(p, "s2")).toEqual(["place"]);
    expect(shotUserRefs(p, "s3")).toEqual(["subject"]);
  });
  it("a prompt-only film (no uploads, a style photo only, a speaking slice only) has none", () => {
    expect(shotUserRefs(plan([{}]), "s1")).toEqual([]);
    expect(shotUserRefs(plan([{}], { references: [ref("style")] }), "s1")).toEqual([]);
    expect(shotUserRefs(plan([{ spec: { speech: { assetId: "a1", inSec: 2, outSec: 5 } } as never }]), "s1")).toEqual([]);
    expect(shotUserRefs(plan([{}]), "nope")).toEqual([]);
  });
  it("the node param survives parseParams (zod would strip an unlisted key)", () => {
    expect(parseParams("shot_video", { motionPrompt: "x", durationSec: 4, userRefs: ["person", "video"] }).userRefs).toEqual(["person", "video"]);
  });
});
