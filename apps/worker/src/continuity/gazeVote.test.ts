import type { ShotVerdict } from "@frameloop/shared";
import { describe, expect, it } from "vitest";
import { withGazeVote, type JudgeInput } from "./judge";

const verdict = (model: string, gaze?: "yes" | "no") => ({ model, checks: gaze ? { gaze: { answer: gaze, reason: `read ${gaze}` } } : {} }) as unknown as ShotVerdict;
const input = { frames: [], sheets: [], characters: [], action: "" } as unknown as JudgeInput;
function reads(...answers: ("yes" | "no")[]) {
  const seen: JudgeInput[] = [];
  const judge = async (_l: unknown, i: JudgeInput) => { seen.push(i); return verdict("gemini-3.5-flash-lite", answers.shift()); };
  return { judge: judge as never, seen };
}

describe("gaze: 2-of-3 vote when flash-lite judges (Shayan 2026-11-22)", () => {
  it("lite says yes, then no, no -> no (the majority), 3 reads, each with its own read number and the same model", async () => {
    const r = reads("no", "no");
    const v = await withGazeVote({} as never, input, verdict("gemini-3.5-flash-lite", "yes"), r.judge);
    expect(v.checks?.gaze?.answer).toBe("no");
    expect(v.checks?.gaze?.reason).toMatch(/gaze vote 2\/3 \(gemini-3.5-flash-lite\)/);
    expect(r.seen.map((i) => [i.vote, i.model])).toEqual([[2, "gemini-3.5-flash-lite"], [3, "gemini-3.5-flash-lite"]]);
  });
  it("two agreeing reads stop the vote (one extra call)", async () => {
    const r = reads("no");
    const v = await withGazeVote({} as never, input, verdict("gemini-3.5-flash-lite", "no"), r.judge);
    expect(v.checks?.gaze?.answer).toBe("no");
    expect(r.seen).toHaveLength(1);
  });
  it("flash (or no gaze check) -> no extra calls", async () => {
    const r = reads();
    expect((await withGazeVote({} as never, input, verdict("gemini-3.5-flash", "yes"), r.judge)).checks?.gaze?.answer).toBe("yes");
    expect((await withGazeVote({} as never, input, verdict("gemini-3.5-flash-lite"), r.judge)).checks?.gaze).toBeUndefined();
    expect(r.seen).toHaveLength(0);
  });
});
