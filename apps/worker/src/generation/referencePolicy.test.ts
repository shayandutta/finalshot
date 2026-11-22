import { describe, expect, it } from "vitest";
import { gateTries, parentState, referenceRetryLine, thirdTry, whenAllTriesFail } from "./referencePolicy";

/** Pure (no DB): Desert Sunset item 1, a failed reference is regenerated up to 3 times and never used. */
describe("references: up to 3 attempts, and a failed one is never used", () => {
  it("references and place plates get 3 attempts, keyframes 2", () => {
    expect(gateTries("character_sheet")).toBe(3);
    expect(gateTries("location_ref")).toBe(3);
    expect(gateTries("shot_keyframe")).toBe(2);
    expect(thirdTry("character_sheet", false)).toBe(true);
    expect(thirdTry("character_sheet", true)).toBe(false);
    expect(thirdTry("location_ref", false)).toBe(true);
    expect(thirdTry("shot_keyframe", false)).toBe(false);
  });
  it("after 3 failed checks a reference FAILS; a place plate keeps its best attempt, flagged", () => {
    expect(whenAllTriesFail("character_sheet")).toBe("fail");
    expect(whenAllTriesFail("shot_keyframe")).toBe("fail");
    expect(whenAllTriesFail("location_ref")).toBe("keep_best_flagged");
  });
  it("a keyframe whose reference FAILED is blocked (never made with it); a failed place plate is dropped (text only)", () => {
    const sheet = { id: "s1", type: "character_sheet", status: "failed" };
    const plate = { id: "l1", type: "location_ref", status: "failed" };
    const ok = { id: "c1", type: "character_sheet", status: "succeeded" };
    const blocked = parentState("shot_keyframe", [ok, sheet]);
    expect(blocked.blocked).toBe(sheet);
    expect(parentState("shot_keyframe", [ok, plate])).toEqual({ use: [ok], dropped: [plate], waiting: [] });
    // a reference still being judged / regenerated: wait for it
    const running = { id: "s2", type: "character_sheet", status: "running" };
    expect(parentState("shot_keyframe", [ok, running])).toEqual({ use: [ok, running], dropped: [], waiting: [running] });
    expect(parentState("shot_keyframe", [ok])).toEqual({ use: [ok], dropped: [], waiting: [] });
    // only keyframes go on without a failed plate
    expect(parentState("shot_video", [{ id: "k", type: "shot_keyframe", status: "failed" }]).blocked?.id).toBe("k");
  });
  it("a reference retry spells out one whole subject with its natural anatomy", () => {
    expect(referenceRetryLine({ kind: "animal" })).toMatch(/One whole animal with one head, one body and its natural number of legs, standing in full side profile/);
    expect(referenceRetryLine({})).toMatch(/One whole person with one head, two arms and two legs/);
    expect(referenceRetryLine({ kind: "vehicle" })).toMatch(/One single vehicle, whole, shown once/);
  });
});
