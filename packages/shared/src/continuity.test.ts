import { describe, expect, it } from "vitest";
import { checkContinuityReply, scoreShot, type Verdict } from "./continuity";

const v = (sameFace: number, outfitMatches = true, settingConsistent = true, reason = "ok"): Verdict => ({ sameFace, outfitMatches, settingConsistent, reason });

describe("scoreShot", () => {
  it("green: face >= 8 on average and everything matches", () => {
    expect(scoreShot([v(9), v(8)]).score).toBe("green");
    expect(scoreShot([v(9), v(8)]).sameFace).toBe(8.5);
  });

  it("amber: face 6-7.9, or one boolean false", () => {
    expect(scoreShot([v(7), v(7.5)]).score).toBe("amber");
    expect(scoreShot([v(9, false), v(9)]).score).toBe("amber"); // outfit wrong in one frame
    expect(scoreShot([v(9, true, false), v(9)]).score).toBe("amber");
  });

  it("red: face < 6, or both booleans false", () => {
    expect(scoreShot([v(5), v(6)]).score).toBe("red"); // average 5.5
    expect(scoreShot([v(9, false, false), v(9)]).score).toBe("red");
  });

  it("averages across frames and reports the worst frame's reason", () => {
    const s = scoreShot([v(9, true, true, "fine"), v(3, false, true, "different person")]);
    expect(s.sameFace).toBe(6);
    expect(s.outfitMatches).toBe(false);
    expect(s.reason).toBe("different person");
  });
});

describe("checkContinuityReply", () => {
  it("rejects reasons longer than 15 words", () => {
    const long = "one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen";
    expect(checkContinuityReply({ frames: [v(9), v(9, true, true, long)] })).toHaveLength(1);
    expect(checkContinuityReply({ frames: [v(9), v(9)] })).toEqual([]);
  });
});
