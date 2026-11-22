import { describe, expect, it } from "vitest";
import { SHOTLIST_PROMPT_VERSION, SHOTLIST_SYSTEM } from "./shotlist";

describe("planner prompt v14: PHASE 4 continuity rules", () => {
  it("is versioned and states the continuity fields and rules", () => {
    expect(SHOTLIST_PROMPT_VERSION).toBe("shotlist-v14");
    expect(SHOTLIST_SYSTEM).toMatch(/"continues": true when this shot picks up the previous shot's action/);
    expect(SHOTLIST_SYSTEM).toMatch(/Its firstFrame starts from the previous shot's\s+endState pose/);
    expect(SHOTLIST_SYSTEM).toMatch(/this shot ENDS MID-MOTION/); // cut on action
    expect(SHOTLIST_SYSTEM).toMatch(/"timePasses": true when time passes before this shot/);
    expect(SHOTLIST_SYSTEM).toMatch(/"direction": the screen direction of the main movement: "ltr"/);
    expect(SHOTLIST_SYSTEM).toMatch(/screen direction is kept across every cut/);
  });
});
