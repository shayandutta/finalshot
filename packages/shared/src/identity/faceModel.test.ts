import { describe, expect, it } from "vitest";
import { afterRefine, bestFace, FACE_MATCH_THRESHOLD, FACE_SKIP_REFINE, faceModelOn, faceRefineEstimateUsd, firstFaceStep } from "./faceModel";

const box = { x: 0.4, y: 0.2, w: 0.2, h: 0.3 };

describe("trained face model rules", () => {
  it("is off unless FACE_MODEL=1", () => {
    expect(faceModelOn({})).toBe(false);
    expect(faceModelOn({ FACE_MODEL: "1" })).toBe(true);
  });
  it("first step: no face -> skip; a clear match -> keep (no spend); else refine", () => {
    expect(firstFaceStep({ faceFound: false, similarity: 0 }).action).toBe("skip");
    expect(firstFaceStep({ faceFound: true, similarity: 0.9 }).action).toBe("skip"); // no box to mask
    expect(firstFaceStep({ faceFound: true, similarity: FACE_SKIP_REFINE, faceBox: box }).action).toBe("keep");
    expect(firstFaceStep({ faceFound: true, similarity: 0.7, faceBox: box }).action).toBe("refine");
  });
  it("after a refine: pass at the threshold; one more pass; then stop", () => {
    expect(afterRefine({ faceFound: true, similarity: FACE_MATCH_THRESHOLD }, 1)).toBe("pass");
    expect(afterRefine({ faceFound: true, similarity: 0.6 }, 1)).toBe("again");
    expect(afterRefine({ faceFound: true, similarity: 0.6 }, 2)).toBe("stop");
    expect(afterRefine({ faceFound: false, similarity: 0.99 }, 1)).toBe("again");
  });
  it("keeps the best-scoring frame; a tie keeps the original", () => {
    const a = { id: "orig", score: { faceFound: true, similarity: 0.7 } };
    expect(bestFace([a, { id: "r1", score: { faceFound: true, similarity: 0.8 } }]).id).toBe("r1");
    expect(bestFace([a, { id: "r1", score: { faceFound: true, similarity: 0.7 } }]).id).toBe("orig");
    expect(bestFace([a, { id: "r1", score: { faceFound: false, similarity: 0.95 } }]).id).toBe("orig");
  });
  it("estimate: 1.5 refines + 2.5 judge calls per linked keyframe", () => {
    expect(faceRefineEstimateUsd(0.105)).toBeCloseTo(1.5 * 0.105 + 2.5 * 0.005, 4);
  });
});
