import { describe, expect, it } from "vitest";
import { conceptBrief, CONCEPT_DEVICES, type Concept } from "@frameloop/shared";
import { CLAUDE_PLANNING_PURPOSES } from "../claude";
import { CACHED_PURPOSES } from "../client";
import { CONCEPT_JUDGE_SYSTEM, CONCEPTS_PROMPT_VERSION, CONCEPTS_SYSTEM, conceptJudgePrompt, conceptsPrompt } from "./concepts";
import { developStoryPrompt, writeScriptPrompt } from "./screenwriter";
import { agentPlanPrompt } from "./shotlist";

const c: Concept = { title: "T", logline: "A keeper ages the coast with every sweep.", worldRule: "each sweep is a year", device: "loop", motif: "a bright line", anchorObject: "a brass key", transitionLanguage: "cut as the beam crosses", sound: "a pulse, then silence", payoff: "the stranger is the boy" };

describe("Part 1 concept prompts", () => {
  it("are versioned and forbid copying a reference film's concept", () => {
    expect(CONCEPTS_PROMPT_VERSION).toBe("concepts-v2");
    expect(CONCEPTS_SYSTEM).toMatch(/never copy, retell or name the concept of any existing film/);
    expect(CONCEPT_JUDGE_SYSTEM).toMatch(/Copying a known film's concept scores 1/);
    for (const d of CONCEPT_DEVICES) expect(CONCEPTS_SYSTEM).toContain(d);
    // the engine's limits are in both (feasibility)
    for (const p of [CONCEPTS_SYSTEM, CONCEPT_JUDGE_SYSTEM]) expect(p).toMatch(/exactly one close-up.*at most 5 seconds|at most 5 seconds.*exactly one close-up/s);
  });

  it("the writer's prompt carries the idea, the avoid list, the note and Script mode's layer rule", () => {
    const p = conceptsPrompt({ text: "a lighthouse", durationSec: 30, mode: "idea", avoid: ["Old: an old one"], note: "darker" });
    expect(p).toContain("<IDEA>\na lighthouse\n</IDEA>");
    expect(p).toContain("- Old: an old one");
    expect(p).toContain("darker");
    const s = conceptsPrompt({ text: "EXT. CLIFF - DUSK. She climbs.", durationSec: 20, mode: "script" });
    expect(s).toContain("<USER_SCRIPT>");
    expect(s).toMatch(/never rewrite the script/);
    expect(conceptJudgePrompt({ text: "x", durationSec: 30, concepts: [c, c, c] })).toContain("Concept 2: {");
  });

  it("the chosen concept reaches the story, script and plan prompts", () => {
    const brief = conceptBrief(c);
    expect(developStoryPrompt("idea", "req", brief)).toContain(`<CONCEPT>\n${brief}`);
    expect(writeScriptPrompt("story", "req", brief)).toContain("each sweep is a year");
    expect(developStoryPrompt("idea", "req")).not.toContain("<CONCEPT>");
    const plan = agentPlanPrompt({ text: "idea", durationSec: 30, aspect: "16:9", references: [], concept: brief });
    expect(plan).toMatch(/<CONCEPT>[\s\S]*cut as the beam crosses[\s\S]*<\/CONCEPT>/);
    expect(agentPlanPrompt({ text: "idea", durationSec: 30, aspect: "16:9", references: [] })).not.toContain("<CONCEPT>");
  });

  it("concepts and their judge are planning purposes (flash, Claude fallback); a regenerate is never cached", () => {
    expect(CLAUDE_PLANNING_PURPOSES).toContain("concepts");
    expect(CLAUDE_PLANNING_PURPOSES).toContain("concept_judge");
    expect(CACHED_PURPOSES.has("concepts")).toBe(false);
  });
});
