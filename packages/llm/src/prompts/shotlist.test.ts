import { describe, expect, it } from "vitest";
import { SHOTLIST_PROMPT_VERSION, SHOTLIST_SYSTEM } from "./shotlist";

describe("planner prompt v14: PHASE 4 continuity rules", () => {
  it("is versioned and states the continuity fields and rules", () => {
    expect(SHOTLIST_PROMPT_VERSION).toBe("shotlist-v16");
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
