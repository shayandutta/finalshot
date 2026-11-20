import { describe, expect, it } from "vitest";
import { CONTINUITY_SYSTEM, continuityPrompt } from "./continuity";

describe("continuity prompt: the planned appearance is the source of truth", () => {
  it("marks a character with a locked appearance as PLANNED APPEARANCE", () => {
    const p = continuityPrompt({
      characters: [{ description: "Leo: a quiet man. Face: glasses. Hair: brown. Build: slim. Outfit: grey t-shirt, dark shorts. Footwear: barefoot." }],
      action: "eats", otherShots: 2,
    });
    expect(p).toContain("Image 1: character reference. PLANNED APPEARANCE (source of truth): Leo");
    expect(p).toContain("Image 2: a frame from ANOTHER shot");
    expect(p).toContain("Image 4: shot frame 1 (start)");
  });

  it("older plans without an appearance fall back to comparing shots", () => {
    expect(continuityPrompt({ characters: [{ description: "Leo: grey t-shirt" }], action: "eats" })).not.toContain("PLANNED APPEARANCE");
    expect(CONTINUITY_SYSTEM).toMatch(/never answer outfit "no" for this shot because another shot differs/);
    expect(CONTINUITY_SYSTEM).toMatch(/the other shots ARE the reference/);
  });
});
