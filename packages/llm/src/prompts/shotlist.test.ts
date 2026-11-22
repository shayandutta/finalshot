import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseScript } from "@frameloop/shared";
import { agentPlanPrompt, SHOTLIST_PROMPT_VERSION, SHOTLIST_SYSTEM } from "./shotlist";

describe("planner prompt v14: PHASE 4 continuity rules", () => {
  it("is versioned and states the continuity fields and rules", () => {
    expect(SHOTLIST_PROMPT_VERSION).toBe("shotlist-v18");
    expect(SHOTLIST_SYSTEM).toMatch(/three-quarter view or profile/);
    // v15 (Desert Sunset items 5-6): pair lock + no human-animal touching, general wording (no case animals)
    expect(SHOTLIST_SYSTEM).toMatch(/"carries"/);
    expect(SHOTLIST_SYSTEM).toMatch(/People and animals do not touch on screen/);
    expect(SHOTLIST_SYSTEM).not.toMatch(/camel/i);
    expect(SHOTLIST_SYSTEM).toMatch(/"continues": true when this shot picks up the previous shot's action/);
    expect(SHOTLIST_SYSTEM).toMatch(/Its firstFrame starts from the previous shot's\s+endState pose/);
    expect(SHOTLIST_SYSTEM).toMatch(/this shot ENDS MID-MOTION/); // cut on action
    expect(SHOTLIST_SYSTEM).toMatch(/"timePasses": true when time passes before this shot/);
    expect(SHOTLIST_SYSTEM).toMatch(/"direction": the screen direction of the main movement: "ltr"/);
    expect(SHOTLIST_SYSTEM).toMatch(/screen direction is kept across every cut/);
  });
});

describe("planner prompt v18: Script mode parses, never rewrites (Part C)", () => {
  const script = readFileSync(join(__dirname, "../../../../evals/judge/regressions/lantern/script.txt"), "utf8");
  it("the Lantern script reaches the planner as its 5 scenes, verbatim, with each scene's shot allowance", () => {
    const scenes = parseScript(script);
    const p = agentPlanPrompt({ text: script, durationSec: 20, aspect: "16:9", references: [], clipSec: 5, shots: { min: 5, max: 6 }, scriptScenes: scenes });
    expect(p).toMatch(/<USER_SCRIPT>/);
    expect(p).not.toMatch(/<IDEA>|screenwriter/);
    for (const sc of scenes) expect(p).toContain(sc.text);
    expect(p).toMatch(/Scene 5 \(EXT\. STONE HOUSE - BLUE DUSK\), place: stone house, 1 to 2 shots/);
    expect(p).toMatch(/Scene 1 \(EXT\. SALT FLAT - BLUE DUSK\), place: salt flat, 1 shot:/);
    expect(SHOTLIST_SYSTEM).toMatch(/parse it, never rewrite it/);
    expect(SHOTLIST_SYSTEM).toMatch(/"seen from behind" = "facing": "away"/);
  });
});
