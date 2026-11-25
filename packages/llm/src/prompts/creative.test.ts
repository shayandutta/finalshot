import { describe, expect, it } from "vitest";
import { AD_FORMULAS, CREATIVE_RUBRIC } from "@frameloop/shared";
import { CREATIVE_PROMPT_VERSION, CREATIVE_SYSTEM, creativeBlock, creativePrompt } from "./creative";
import { developStoryPrompt, writeScriptPrompt } from "./screenwriter";
import { agentPlanPrompt } from "./shotlist";

describe("creative director prompts (ads gap #1)", () => {
  it("the system prompt names every formula and the rubric, and asks for 2-3 candidates", () => {
    expect(CREATIVE_PROMPT_VERSION).toBe("creative-v1");
    for (const f of AD_FORMULAS) expect(CREATIVE_SYSTEM).toContain(`"${f}"`);
    for (const k of CREATIVE_RUBRIC) expect(CREATIVE_SYSTEM).toContain(`"${k}"`);
    expect(CREATIVE_SYSTEM).toMatch(/Write 2 or 3 candidates, each on a DIFFERENT formula/);
  });
  it("the user prompt carries the brief, the length and the product", () => {
    const p = creativePrompt({ text: "an ad for Northfield coffee", durationSec: 30, aspect: "9:16", product: "Northfield coffee tin" });
    expect(p).toContain("<BRIEF>\nan ad for Northfield coffee\n</BRIEF>");
    expect(p).toContain("Length: 30 seconds, aspect 9:16.");
    expect(p).toContain("The product: Northfield coffee tin");
  });
  it("the <CREATIVE> block reaches the shot list and the screenwriter only when the step ran", () => {
    const base = { text: "an ad", durationSec: 30, aspect: "16:9", references: [], style: "ad" as const };
    expect(agentPlanPrompt({ ...base, creative: "Premise: X" })).toContain(creativeBlock("Premise: X").join("\n"));
    expect(agentPlanPrompt(base)).not.toContain("<CREATIVE>");
    expect(developStoryPrompt("idea", "req", undefined, "Premise: X")).toMatch(/<CREATIVE>\nPremise: X\nTell exactly this ad/);
    expect(writeScriptPrompt("story", "req")).not.toContain("<CREATIVE>");
  });
});
