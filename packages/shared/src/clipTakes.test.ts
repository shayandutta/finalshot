import { describe, expect, it } from "vitest";
import { clipTakes, retakeBlockReason, RetakeBody, withRetakeNote } from "./clipTakes";

describe("Retake clip", () => {
  it("appends the note to the Wan prompt as one sentence; no note leaves it untouched", () => {
    expect(withRetakeNote("Camera: static. He walks.", "  slower walk, no  head turn. ")).toBe("Camera: static. He walks. slower walk, no head turn.");
    expect(withRetakeNote("Camera: static.", undefined)).toBe("Camera: static.");
    expect(withRetakeNote("Camera: static.", "   ")).toBe("Camera: static.");
  });
  it("lists finished takes newest first and marks the one the shot uses", () => {
    const jobs = [
      { id: "a", status: "succeeded", outputKey: "k/a.mp4", request: { seed: 1 }, finishedAt: "2026-11-23T10:00:00Z" },
      { id: "b", status: "succeeded", outputKey: "k/b.mp4", request: { seed: 2, retakeNote: "slower" }, finishedAt: "2026-11-23T11:00:00Z" },
      { id: "c", status: "failed", outputKey: null, request: {}, finishedAt: "2026-11-23T12:00:00Z" },
    ];
    const t = clipTakes({ outputKey: "k/a.mp4" }, jobs);
    expect(t.map((x) => [x.jobId, x.current, x.seed, x.note])).toEqual([["b", false, 2, "slower"], ["a", true, 1, null]]);
  });
  it("only after the film exists, never in flight, never a clip the next shot continues from", () => {
    const ok = { videoType: "shot_video", videoStatus: "succeeded", hasOutput: true, filmExists: true, inFlight: false, feedsKeyframe: false };
    expect(retakeBlockReason(ok)).toBeNull();
    expect(retakeBlockReason({ ...ok, filmExists: false })).toMatch(/film/);
    expect(retakeBlockReason({ ...ok, inFlight: true })).toMatch(/still being made/);
    expect(retakeBlockReason({ ...ok, feedsKeyframe: true })).toMatch(/continues from/);
  });
  it("the note is capped", () => {
    expect(RetakeBody.safeParse({ note: "x".repeat(301) }).success).toBe(false);
    expect(RetakeBody.parse({})).toEqual({});
  });
});
