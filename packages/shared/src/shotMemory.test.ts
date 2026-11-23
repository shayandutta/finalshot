import { describe, expect, it } from "vitest";
import { labelTake, memorySummary, shotRecords, type NodeRow, type TakeRow } from "./shotMemory";

const t = (jobId: string, min: number, extra: Partial<TakeRow> = {}): TakeRow => ({ jobId, status: "succeeded", createdAt: new Date(2026, 10, 23, 12, min), outputKey: `k/${jobId}`, request: { prompt: `p ${jobId}`, modelId: "vertex:gemini-image", refImages: ["a", "b"] }, ...extra });
const node = (takes: TakeRow[], extra: Partial<NodeRow> = {}): NodeRow => ({
  id: "n1", projectId: "p1", userId: "u1", type: "shot_keyframe", planKey: "s4", modelId: "vertex:gemini-image", outputKey: takes.at(-1)?.outputKey ?? null, approved: null,
  params: { spec: { size: "close", lensMm: 85, time: "morning", light: "soft daylight", mood: "quiet", place: { name: "Birch wood", description: "snowy birches", interior: false }, people: 1 } },
  takes, ...extra,
});

describe("shotRecords", () => {
  it("reads the craft fields, prompt, model and ref count", () => {
    const [r] = shotRecords(node([t("j1", 0)]));
    expect(r!.look).toMatchObject({ size: "close", lensMm: 85, time: "morning", interior: false, place: "Birch wood: snowy birches", people: 1 });
    expect(r!.prompt).toBe("p j1");
    expect(r!.refCount).toBe(2);
    expect(r!.kind).toBe("keyframe");
  });
  it("a retake note on the next take is a complaint about the previous one", () => {
    const rs = shotRecords(node([t("j1", 0), t("j2", 5, { request: { prompt: "p2", retakeNote: "camera too smooth" } })], { type: "shot_video" }));
    expect(rs[0]).toMatchObject({ complaint: "camera too smooth", label: "bad", strength: "strong" });
    expect(rs[1]!.complaint).toBeNull();
  });
  it("approved and in use is strong good; a replaced take is weak bad", () => {
    const rs = shotRecords(node([t("j1", 0), t("j2", 5)], { approved: true }));
    expect(rs[0]).toMatchObject({ superseded: true, label: "bad", strength: "weak" });
    expect(rs[1]).toMatchObject({ isCurrent: true, label: "good", strength: "strong" });
  });
  it("a human rating beats every other signal", () => {
    const ratings = new Map([["j1", { rating: 5, note: "the standard", by: "approver" }]]);
    const rs = shotRecords(node([t("j1", 0), t("j2", 5, { request: { retakeNote: "x" } })]), ratings);
    expect(rs[0]).toMatchObject({ label: "good", strength: "strong" });
    expect(rs[0]!.why).toContain("the standard");
  });
  it("skips failed takes and non-shot nodes", () => {
    expect(shotRecords(node([t("j1", 0, { status: "failed" })]))).toHaveLength(0);
    expect(shotRecords(node([t("j1", 0)], { type: "character_sheet" }))).toHaveLength(0);
    expect(shotRecords(node([t("j1", 0)], { modelId: "mock:video" }))).toHaveLength(0);
  });
  it("keyframe gate verdict: failed checks are listed and a failed take is weak bad", () => {
    const gate = [{ ok: false, score: "red", checks: { identity: { answer: "no" }, anatomy: { answer: "yes" } } }];
    const [r] = shotRecords(node([t("j1", 0, { request: { gate } })], { outputKey: "other" }));
    expect(r!.judge).toEqual({ ok: false, score: "red", failed: ["identity"] });
    expect(r).toMatchObject({ label: "bad", strength: "weak" });
  });
});

describe("labelTake", () => {
  const base = { rating: null, complaint: null, approved: null, isCurrent: false, superseded: false, judge: { ok: null, score: null, failed: [] } };
  it("in use and never judged is weak good", () => expect(labelTake({ ...base, isCurrent: true })).toMatchObject({ label: "good", strength: "weak" }));
  it("no outcome is unknown", () => expect(labelTake(base).label).toBe("unknown"));
  it("in use + judge pass is weak good", () => expect(labelTake({ ...base, isCurrent: true, judge: { ok: true, score: "green", failed: [] } })).toMatchObject({ label: "good", strength: "weak" }));
  it("a 3/5 rating falls through to the other signals", () => expect(labelTake({ ...base, rating: { rating: 3, note: "", by: "a" }, complaint: "x" }).label).toBe("bad"));
});

it("memorySummary counts kind.label.strength", () => {
  const rs = shotRecords(node([t("j1", 0), t("j2", 5)], { approved: true }));
  expect(memorySummary(rs)).toEqual({ "keyframe.bad.weak": 1, "keyframe.good.strong": 1 });
});
