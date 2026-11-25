import { describe, expect, it } from "vitest";
import { COVERAGE_ROLES } from "@frameloop/shared";
import { agentPlanPrompt, SCENE_BLOCKING } from "./shotlist";

describe("the scene blocking block (ads gaps #2/#3)", () => {
  const base = { text: "a woman returns a boxed husband to a deadpan clerk", durationSec: 30, aspect: "16:9", references: [] };
  it("is sent only when asked", () => {
    expect(agentPlanPrompt({ ...base, blocking: true })).toContain(SCENE_BLOCKING);
    expect(agentPlanPrompt(base)).not.toContain("<SCENE_BLOCKING>");
  });
  it("names every coverage role and keeps positions in the SET, not the frame", () => {
    for (const r of COVERAGE_ROLES) expect(SCENE_BLOCKING).toContain(`\\"${r}\\"`.replace(/\\/g, ""));
    expect(SCENE_BLOCKING).toMatch(/never a place in the frame/);
  });
});
