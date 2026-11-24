import { describe, expect, it } from "vitest";
import { cosine, memoryLines, recipeText, retrieve, ruleLines, type MemoryCandidate } from "./recipeMemory";

const look = { size: "close", lensMm: 85, angle: "eye_level", move: "static", time: "morning", interior: false, place: "Birch wood", light: "soft daylight", mood: "quiet", intensity: null, people: 1, style: null };
const cand = (id: string, projectId: string, vector: number[], extra: Partial<MemoryCandidate["record"]> = {}): MemoryCandidate => ({
  vector,
  record: { jobId: id, nodeId: id, projectId, userId: "u1", kind: "keyframe", label: "good", strength: "strong", why: "", look, complaint: null, rating: null, spec: {}, ...extra },
});

describe("recipeText", () => {
  it("is the craft fields in words, no ids", () => {
    expect(recipeText(look, "she looks up")).toBe("close shot; 85mm lens; eye level angle; camera static; exterior; morning; place: Birch wood; light: soft daylight; mood: quiet; 1 person; action: she looks up");
  });
});

describe("retrieve", () => {
  const q = [1, 0];
  it("keeps the tenant, drops the excluded project and below-threshold matches, one per project", () => {
    const pool = [
      cand("a", "p1", [1, 0]), cand("a2", "p1", [0.99, 0.1]), cand("b", "p2", [0.9, 0.3]),
      cand("c", "p3", [0, 1]), cand("d", "p4", [1, 0], { userId: "other" }), cand("e", "p0", [1, 0]),
    ];
    const r = retrieve(q, pool, { userId: "u1", excludeProjectId: "p0" });
    expect(r.good.map((g) => g.c.record.jobId)).toEqual(["a", "b"]);
  });
  it("weak labels rank below strong at equal similarity", () => {
    const r = retrieve(q, [cand("w", "p1", [1, 0], { strength: "weak" }), cand("s", "p2", [1, 0])], { userId: "u1" });
    expect(r.good[0]!.c.record.jobId).toBe("s");
  });
  it("bad shots count only with a human reason", () => {
    const pool = [cand("x", "p1", [1, 0], { label: "bad", strength: "weak" }), cand("y", "p2", [1, 0], { label: "bad", complaint: "camera too smooth" })];
    expect(retrieve(q, pool, { userId: "u1" }).bad.map((b) => b.c.record.jobId)).toEqual(["y"]);
  });
});

describe("memoryLines", () => {
  it("craft from good shots, the approver's words from bad ones", () => {
    const r = retrieve([1, 0], [cand("g", "p1", [1, 0]), cand("b", "p2", [1, 0], { label: "bad", rating: { rating: 2, note: "s2 clip v1: face washed", by: "approver" } })], { userId: "u1" });
    const lines = memoryLines(r);
    expect(lines[0]).toContain("85mm, soft daylight");
    expect(lines[1]).toBe("On similar shots the approver rejected: face washed. Avoid that.");
  });
  it("nothing similar -> no lines", () => expect(memoryLines({ good: [], bad: [] })).toEqual([]));
  it("cosine of orthogonal vectors is 0", () => expect(cosine([1, 0], [0, 1])).toBe(0));
});

describe("ruleLines (M3)", () => {
  const r = (text: string, extra: Partial<{ kind: string; useCase: string | null; status: string }> = {}) => ({ kind: "keyframe", useCase: null, status: "approved", text, ...extra });
  it("only approved rules of this kind and use case, deduped, one line", () => {
    const lines = ruleLines([r("no on-camera flash."), r("no on-camera flash"), r("faces fully detailed", { useCase: "brand_hero" }), r("x", { status: "proposed" }), r("y", { kind: "clip" })], "keyframe", "social");
    expect(lines).toEqual(["House rules from the approver: no on-camera flash"]);
  });
  it("none -> no line", () => expect(ruleLines([], "keyframe")).toEqual([]));
});
