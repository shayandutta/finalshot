import { describe, expect, it } from "vitest";
import { checkContinuityReply, scoreShot, type ContinuityReply } from "./continuity";

const r = (over: Partial<ContinuityReply> = {}): ContinuityReply => ({
  medium: "photograph", mediumConsistent: true,
  identity: 9, outfit: 9, setting: 9, style: 8, realism: 8, anatomy: 8, artifacts: 9,
  reason: "consistent", ...over,
});

describe("scoreShot (judge v2: strict)", () => {
  it("green only when every criterion >= 7", () => {
    expect(scoreShot(r()).score).toBe("green");
    expect(scoreShot(r({ realism: 7 })).score).toBe("green");
  });

  it("amber when the worst criterion is 5-6, and names it", () => {
    const v = scoreShot(r({ outfit: 6, reason: "jacket colour shifts" }));
    expect(v.score).toBe("amber");
    expect(v.reason).toBe("outfit 6/10 · jacket colour shifts");
    expect(v.outfitMatches).toBe(false);
  });

  it("red when any criterion <= 4, even if the face is perfect", () => {
    // the Paratha failure: same face, but shorts in one shot and trousers in another
    const v = scoreShot(r({ identity: 10, outfit: 3, reason: "shorts become khaki trousers" }));
    expect(v.score).toBe("red");
    expect(v.reason).toMatch(/^outfit 3\/10/);
  });

  it("photographic look: anything that is not a photograph is red, whatever the scores", () => {
    const v = scoreShot(r({ medium: "anime" }));
    expect(v.score).toBe("red");
    expect(v.reason).toMatch(/looks like anime, not a photograph/);
    expect(scoreShot(r({ medium: "3d_render" })).score).toBe("red");
    expect(scoreShot(r({ medium: "anime" }), { photographic: false }).score).toBe("green"); // animated looks allowed later (Q4)
  });

  it("a frame drawn in another style mid-shot caps style at 4 -> red", () => {
    const v = scoreShot(r({ mediumConsistent: false }));
    expect(v.score).toBe("red");
    expect(v.criteria.style).toBe(4);
  });

  it("keeps the old fields for the badge: sameFace = identity", () => {
    const v = scoreShot(r({ identity: 8 }));
    expect(v.sameFace).toBe(8);
    expect(v.criteria).toMatchObject({ identity: 8, outfit: 9, realism: 8 });
  });
});

describe("checkContinuityReply", () => {
  it("rejects reasons longer than 15 words", () => {
    const long = "one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen";
    expect(checkContinuityReply(r({ reason: long }))).toHaveLength(1);
    expect(checkContinuityReply(r())).toEqual([]);
  });
});
