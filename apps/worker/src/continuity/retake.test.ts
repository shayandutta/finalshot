import { describe, expect, it } from "vitest";
import { bestOfTwo, betterTake, retakeOnce, type TakeCheck } from "./retake";

/** CLIP_RETAKE (item 4), with fakes: no video is generated, nothing is paid. */
const pass: TakeCheck = { failed: false, score: "green", hard: 0, soft: 0, reason: "consistent", judgedBy: "gemini-3.5-flash-lite" };
const fail = (hard: number, soft = 0, score: TakeCheck["score"] = "red"): TakeCheck => ({ failed: true, score, hard, soft, reason: `clip: ${hard} hard`, judgedBy: "gemini-3.5-flash-lite" });

/** A fake generation path: counts the retakes it was asked for. */
function fake(checks: (TakeCheck | null)[]) {
  let retakes = 0;
  const checked: string[] = [];
  return {
    check: async (take: string) => { checked.push(take); return checks[checked.length - 1] ?? null; },
    retake: async () => { retakes++; return `take${retakes + 1}`; },
    get retakes() { return retakes; },
    checked,
  };
}

describe("retakeOnce", () => {
  it("pass: the first take is kept, no retake", async () => {
    const f = fake([pass]);
    const r = await retakeOnce("take1", f.check, f.retake);
    expect(r).toMatchObject({ kept: "take1", keptTake: 1, retook: false, flagged: false });
    expect(f.retakes).toBe(0);
  });

  it("fail -> pass: ONE retake, the retake is kept, not flagged", async () => {
    const f = fake([fail(1), pass]);
    const r = await retakeOnce("take1", f.check, f.retake);
    expect(r).toMatchObject({ kept: "take2", keptTake: 2, retook: true, flagged: false });
    expect(f.retakes).toBe(1);
    expect(f.checked).toEqual(["take1", "take2"]);
  });

  it("fail -> fail: never a third take; the better take is kept and flagged", async () => {
    const worseSecond = fake([fail(1), fail(2)]);
    expect(await retakeOnce("take1", worseSecond.check, worseSecond.retake)).toMatchObject({ kept: "take1", keptTake: 1, retook: true, flagged: true });
    expect(worseSecond.retakes).toBe(1);
    const betterSecond = fake([fail(2), fail(1)]);
    expect(await retakeOnce("take1", betterSecond.check, betterSecond.retake)).toMatchObject({ kept: "take2", keptTake: 2, flagged: true });
    expect(betterSecond.retakes).toBe(1);
  });

  it("the judge could not check: an unchecked first take is kept without a retake; an unchecked retake is kept", async () => {
    const out = fake([null]);
    expect(await retakeOnce("take1", out.check, out.retake)).toMatchObject({ kept: "take1", retook: false, flagged: false });
    expect(out.retakes).toBe(0);
    const outLater = fake([fail(1), null]);
    expect(await retakeOnce("take1", outLater.check, outLater.retake)).toMatchObject({ kept: "take2", retook: true, flagged: false });
  });

  it("the retake is told why the first take failed", async () => {
    let why: TakeCheck | undefined;
    await retakeOnce("take1", fake([fail(1), pass]).check, async (w) => { why = w; return "take2"; });
    expect(why?.reason).toBe("clip: 1 hard");
  });
});

describe("betterTake", () => {
  it("fewer hard problems, then the better score, then fewer soft ones; a tie keeps the first", () => {
    expect(betterTake(fail(1), fail(2))).toBe(1);
    expect(betterTake(fail(2), fail(1))).toBe(2);
    expect(betterTake(fail(1, 0, "red"), fail(1, 0, "amber"))).toBe(2);
    expect(betterTake(fail(1, 3), fail(1, 1))).toBe(2);
    expect(betterTake(fail(1, 1), fail(1, 1))).toBe(1);
  });
});

describe("B4 best-of-2 (BEST_OF=2): two takes always, the better kept, the other returned", () => {
  const axes = (bad: number) => ({ motion: bad < 1, artifacts: bad < 2, identity: bad < 3, startState: true, action: true });
  const ok = (bad: number, soft = 0): TakeCheck => ({ ...pass, score: bad ? "amber" : "green", soft, axes: axes(bad) });
  it("both pass: the one with fewer failed axes wins; a tie keeps the first", async () => {
    const r = await bestOfTwo("t1", async (_t, n) => (n === 1 ? ok(2) : ok(1)), async () => "t2");
    expect(r).toMatchObject({ kept: "t2", keptTake: 2, other: "t1", otherTake: 1, flagged: false, retook: true });
    const tie = await bestOfTwo("t1", async () => ok(0), async () => "t2");
    expect(tie).toMatchObject({ kept: "t1", other: "t2" });
  });
  it("a hard problem loses to a clean take; both failed = the better, flagged", async () => {
    expect((await bestOfTwo("t1", async (_t, n) => (n === 1 ? fail(1) : ok(2)), async () => "t2")).kept).toBe("t2");
    const both = await bestOfTwo("t1", async (_t, n) => (n === 1 ? fail(1) : fail(2)), async () => "t2");
    expect(both).toMatchObject({ kept: "t1", flagged: true });
  });
  it("an unchecked take is not compared; a second take the provider could not make keeps the first", async () => {
    expect((await bestOfTwo("t1", async (_t, n) => (n === 1 ? null : pass), async () => "t2")).kept).toBe("t2");
    expect((await bestOfTwo("t1", async (_t, n) => (n === 1 ? pass : null), async () => "t2")).kept).toBe("t1");
    expect((await bestOfTwo("t1", async () => null, async () => "t2")).kept).toBe("t1");
    const same = await bestOfTwo("t1", async () => pass, async () => "t1");
    expect(same).toMatchObject({ kept: "t1", retook: false, checks: [pass] });
    expect(same.other).toBeUndefined();
  });
});
