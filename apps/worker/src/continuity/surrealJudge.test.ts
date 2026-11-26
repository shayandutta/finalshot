import { LlmClient, QuotaExceededError, SURREAL_CHECK_SYSTEM, type LlmRequest, type LlmTransport } from "@frameloop/llm";
import { describe, expect, it } from "vitest";
import { takeCheckOf, type ClipCheck } from "./processor";
import { checkClipSurreal, surrealFrameSec, surrealSoftProblem } from "./surrealJudge";

/** Gap #17: did the planned impossible event happen in the clip? Fake judge, fake frames ($0, no network, no ffmpeg). */

function fakeLlm(answer: (req: LlmRequest) => unknown) {
  const calls: LlmRequest[] = [];
  const transport = {
    name: "fake",
    complete: async (req: LlmRequest) => {
      calls.push(req);
      const a = answer(req);
      if (a instanceof Error) throw a;
      return { text: JSON.stringify(a), inputTokens: 0, outputTokens: 0, model: "gemini-3.5-flash" };
    },
  } as LlmTransport;
  return { llm: new LlmClient(transport), calls };
}
const reply = (happened: string[]) => ({ frames: happened.map((_, i) => ({ note: `frame ${i + 1}` })), items: [{ id: "E1", happened, reason: "from the frames" }] });
const opts = { duration: async () => 5, frames: async (_v: Buffer, f: number[]) => f.map(() => Buffer.from("png")) };
const wingsShot = { spec: { surreal: [{ element: "white wings", behaviour: "sprout from her back" }] } };

describe("checkClipSurreal", () => {
  it("frames before and after the planned moment; the judge is blind to timing; happened = no problem", async () => {
    const { llm, calls } = fakeLlm(() => reply(["no", "no", "yes", "yes"]));
    const r = await checkClipSurreal(llm, Buffer.from("mp4"), wingsShot, opts);
    expect(r).toMatchObject({ version: "surreal-v1", plannedSec: 2.5, frameSec: [0.5, 1.5, 3.5, 4.5], verdicts: [{ id: "E1", verdict: "happened" }], judgedBy: expect.any(String) });
    expect(surrealSoftProblem(r)).toBe(false);
    expect(calls[0]!.system).toBe(SURREAL_CHECK_SYSTEM);
    expect(calls[0]!.purpose).toBe("continuity");
    expect(calls[0]!.prompt).toContain("E1: white wings: sprout from her back");
    expect(calls[0]!.prompt).not.toMatch(/planned|should|middle/i);
  });
  it("missing = one soft problem in the take check, never a failed clip", async () => {
    const { llm } = fakeLlm(() => reply(["no", "no", "no", "no"]));
    const r = await checkClipSurreal(llm, Buffer.from("mp4"), wingsShot, opts);
    expect(r!.verdicts![0]!.verdict).toBe("missing");
    expect(surrealSoftProblem(r)).toBe(true);
    const base = { verdict: { score: "green", reason: "ok", clip: { hard: [], soft: [] } }, motion: null, judgedBy: "flash" } as unknown as ClipCheck;
    const without = takeCheckOf(base), withMissing = takeCheckOf({ ...base, surreal: r });
    expect(withMissing.soft).toBe(without.soft + 1);
    expect(withMissing.failed).toBe(without.failed);
    expect(withMissing.hard).toBe(without.hard);
  });
  it("no planned event (a whale there from the first frame, or a living still): nothing recorded, no call", async () => {
    const { llm, calls } = fakeLlm(() => reply(["yes"]));
    expect(await checkClipSurreal(llm, Buffer.from("x"), { spec: { surreal: [{ element: "a whale", behaviour: "floats in the sky" }] } }, opts)).toBeUndefined();
    expect(await checkClipSurreal(llm, Buffer.from("x"), { motion: "ambient", ...wingsShot }, opts)).toBeUndefined();
    expect(calls).toHaveLength(0);
  });
  it("quota or an error: a record with the reason, never a throw, never a problem", async () => {
    const { llm } = fakeLlm(() => new QuotaExceededError("judge daily quota used up"));
    const r = await checkClipSurreal(llm, Buffer.from("x"), wingsShot, opts);
    expect(r!.error).toMatch(/^quota: /);
    expect(surrealSoftProblem(r)).toBe(false);
  });
  it("frame times stay inside the clip", () => {
    expect(surrealFrameSec(5)).toEqual([0.5, 1.5, 3.5, 4.5]);
    expect(() => surrealFrameSec(0)).toThrow();
  });
});
