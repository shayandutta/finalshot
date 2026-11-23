import { describe, expect, it } from "vitest";
import { engineSize, keyframeEngine } from "./modalImage";

describe("keyframe engine B (Shayan 2026-11-23: row B is the default)", () => {
  it("defaults to klein base; KEYFRAME_ENGINE=klein4b switches back", () => {
    expect(keyframeEngine({})).toBe("kleinbase4b");
    expect(keyframeEngine({ KEYFRAME_ENGINE: "klein4b" })).toBe("klein4b");
  });
  it("engine B renders at max resolution (long side 1920, multiples of 16); klein4b keeps the size", () => {
    expect(engineSize("kleinbase4b", 1024, 576)).toEqual({ width: 1920, height: 1088 });
    expect(engineSize("kleinbase4b", 768, 1024)).toEqual({ width: 1440, height: 1920 });
    expect(engineSize("klein4b", 1024, 576)).toEqual({ width: 1024, height: 576 });
  });
});
