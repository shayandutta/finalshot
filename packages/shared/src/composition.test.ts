import { describe, expect, it } from "vitest";
import { sameComposition } from "./continuity";

describe("Part A4: repeated framing between consecutive keyframes", () => {
  const lantern = { subject: "right", facing: "left", size: "medium", height: "eye" } as const; // Lantern: every shot like this
  it("same third, facing, size and camera height = a repeat", () => expect(sameComposition(lantern, { ...lantern })).toBe(true));
  it("any one change (size, side, facing, height) is a new framing; no subject or no data is never a repeat", () => {
    expect(sameComposition(lantern, { ...lantern, size: "wide" })).toBe(false);
    expect(sameComposition(lantern, { ...lantern, subject: "left" })).toBe(false);
    expect(sameComposition({ ...lantern, subject: "none" }, { ...lantern, subject: "none" })).toBe(false);
    expect(sameComposition(undefined, lantern)).toBe(false);
  });
});
