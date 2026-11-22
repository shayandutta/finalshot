import { describe, expect, it } from "vitest";
import { gateRecord, logJudged, type GateResult } from "./keyframeGate";

/** Item 8 (Desert Sunset review): every judged reference, keyframe and clip says which model judged it. Pure. */
const gate = (model?: string): GateResult => ({
  ok: false, problems: ["gaze doesn't match the plan: pupils centred"], warnings: [], hueShare: 0.3, planned: 1, hard: false,
  verdict: { score: "amber", medium: "photograph", people: 1, samePersonRepeated: false, reason: "gaze", checks: undefined, accessories: undefined, model, shotMatch: undefined, interior: false },
});

describe("judged by (item 8)", () => {
  it("each gate try in the job record (request.gate[]) names its judge model", () => {
    expect(gateRecord(gate("gemini-3.5-flash"))).toMatchObject({ judgedBy: "gemini-3.5-flash", model: "gemini-3.5-flash", ok: false });
    expect(gateRecord(gate("gemini-3.5-flash-lite")).judgedBy).toBe("gemini-3.5-flash-lite");
    expect(gateRecord(gate("claude-sonnet-5-5")).judgedBy).toBe("claude");
    expect(gateRecord(gate(undefined)).judgedBy).toBe("unknown");
  });

  it("the worker log line for a keyframe or reference says who judged it", () => {
    const lines: { obj: Record<string, unknown>; msg: string }[] = [];
    const logger = { info: (obj: Record<string, unknown>, msg: string) => lines.push({ obj, msg }) } as never;
    logJudged({ logger }, { node: { id: "n1", type: "shot_keyframe" }, projectId: "p1" }, "keyframe", gate("gemini-3.5-flash-lite"));
    logJudged({ logger }, { node: { id: "n2", type: "character_sheet" }, projectId: "p1" }, "reference", gate("claude-sonnet-5-5"));
    expect(lines[0]).toMatchObject({ msg: "keyframe judged (judged by gemini-3.5-flash-lite)", obj: { nodeId: "n1", judgedBy: "gemini-3.5-flash-lite", ok: false } });
    expect(lines[1]).toMatchObject({ msg: "reference judged (judged by claude)", obj: { nodeId: "n2", nodeType: "character_sheet", judgeModel: "claude-sonnet-5-5" } });
  });
});
