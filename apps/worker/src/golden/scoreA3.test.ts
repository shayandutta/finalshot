import { describe, expect, it } from "vitest";
import type { ShotVerdict } from "@frameloop/shared";
import { judgeWithRetry } from "../continuity/judge";
import { scoreAnswers } from "./scoreA3";

const v = (over: Partial<ShotVerdict> = {}): ShotVerdict => ({
  score: "green", sameFace: 10, outfitMatches: true, settingConsistent: true, reason: "ok", medium: "photograph",
  criteria: { identity: 10, outfit: 10, setting: 10, style: 10, realism: 10, anatomy: 10, artifacts: 10 },
  checks: { photograph: { answer: "yes", reason: "r" }, sameLight: { answer: "no", reason: "dusk then day" } } as ShotVerdict["checks"],
  people: 1, samePersonRepeated: false, ...over,
});

describe("scoreA3 (judge v14 columns)", () => {
  it("reports peopleCount, sameLight and propCount", () => {
    const a = scoreAnswers(v({ objects: [{ item: "Red Door", count: 2, reason: "two doors" }] }), 1);
    expect(a).toMatchObject({ peopleCount: "yes", sameLight: "no", propCount: "no", photograph: "yes", gaze: "n/a" });
    expect(scoreAnswers(v({ people: 3, samePersonRepeated: true }), 1).peopleCount).toBe("no");
    expect(scoreAnswers(v({ people: 1, samePersonRepeated: true }), 1).peopleCount).toBe("no");
    expect(scoreAnswers(v(), 1).propCount).toBe("n/a");
    expect(scoreAnswers(v({ objects: [{ item: "Red Door", count: 1, reason: "one" }] }), 1).propCount).toBe("yes");
  });
  it("a 503 is retried once after 30 s; other errors and a second 503 are not hidden", async () => {
    const waits: number[] = [];
    const wait = async (ms: number) => void waits.push(ms);
    let calls = 0;
    const ok = await judgeWithRetry(async () => { if (calls++ === 0) throw new Error('{"error":{"code":503,"status":"UNAVAILABLE"}}'); return v(); }, wait);
    expect(ok.score).toBe("green");
    expect(waits).toEqual([30_000]);
    await expect(judgeWithRetry(async () => { throw new Error("503 high demand"); }, wait)).rejects.toThrow(/503/);
    await expect(judgeWithRetry(async () => { throw new Error("bad JSON"); }, wait)).rejects.toThrow("bad JSON");
    expect(waits).toEqual([30_000, 30_000]);
  });
});
