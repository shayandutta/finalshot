import { describe, expect, it } from "vitest";
import { CLIP_CHECK_SYSTEM, CLIP_CHECK_VERSION, clipCheckPrompt } from "./clipCheck";

describe("clip check prompt (Desert Sunset item 4)", () => {
  it("stays GENERAL: no creature, place or prop of a regression case is named", () => {
    const text = `${CLIP_CHECK_SYSTEM}\n${clipCheckPrompt({ frames: 5, fractions: [0, 0.25, 0.5, 0.75, 1] })}`;
    expect(text).not.toMatch(/camel|horse|dromedar|desert|dune|turban|rider|twilight/i);
  });

  it("names each frame and when it was taken; nothing about what the clip should show", () => {
    const p = clipCheckPrompt({ frames: 5, fractions: [0, 0.25, 0.5, 0.75, 1] });
    expect(p).toContain("Image 1: frame 1 of the clip (at 0%).");
    expect(p).toContain("Image 5: frame 5 of the clip (at 100%).");
    expect(p).toContain("exactly 5 entries");
    expect(clipCheckPrompt({ frames: 3 })).toContain("Image 3: frame 3 of the clip.");
  });

  it("has a version (part of the cache key)", () => {
    expect(CLIP_CHECK_VERSION).toBe("clip-v1");
  });
});
