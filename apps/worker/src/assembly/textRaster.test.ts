import { describe, expect, it } from "vitest";
import { brandFontFile } from "./endCard";
import { fillPolygons, flattenQuadratic, loadFont, rasterizeLine } from "./textRaster";

describe("end-card line in the brand font, no drawtext (Shayan 2026-11-23)", () => {
  it("fills a square exactly and flattens an all-off-curve contour into a closed loop", () => {
    const cov = fillPolygons([[[1, 1], [3, 1], [3, 3], [1, 3]]], 4, 4);
    expect(Array.from(cov).map((v) => Math.round(v))).toEqual([0, 0, 0, 0, 0, 1, 1, 0, 0, 1, 1, 0, 0, 0, 0, 0]);
    const ring = flattenQuadratic([{ x: 0, y: 1, on: false }, { x: 1, y: 0, on: false }, { x: 0, y: -1, on: false }, { x: -1, y: 0, on: false }]);
    expect(ring.length).toBeGreaterThan(8);
    expect(ring[0]![0]).toBeCloseTo(ring.at(-1)![0], 6);
  });
  const file = brandFontFile();
  it.skipIf(!file)("reads Instrument Serif (WOFF, TrueType outlines) and draws a line with ink, wider for longer text", () => {
    const f = loadFont(file!);
    expect(f.unitsPerEm).toBeGreaterThan(0);
    const H = f.glyphIndex("H".codePointAt(0)!);
    expect(H).toBeGreaterThan(0);
    expect(f.contours(H).length).toBeGreaterThan(0);
    const a = rasterizeLine("Home", [f], 45, 1920, [242, 238, 230])!;
    const b = rasterizeLine("Every journey ends at home", [f], 45, 1920, [242, 238, 230])!;
    expect(b.width).toBeGreaterThan(a.width * 3);
    let ink = 0;
    for (let i = 3; i < a.rgba.length; i += 4) ink += a.rgba[i]!;
    expect(ink / 255 / (a.width * a.height)).toBeGreaterThan(0.08);
    // too long for the card: the size shrinks to fit 90% of it
    const c = rasterizeLine("A".repeat(40), [f], 45, 320, [255, 255, 255])!;
    expect(c.width).toBeLessThanOrEqual(0.9 * 320 + 6);
    expect(rasterizeLine("  ", [f], 45, 320, [255, 255, 255])).toBeNull();
  });
});
