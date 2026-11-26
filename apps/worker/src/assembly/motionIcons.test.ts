import { describe, expect, it } from "vitest";
import { FILLED_ICONS, MOTION_ICONS } from "@frameloop/shared";
import { LUCIDE_ICONS, LUCIDE_SOURCE } from "./lucideIcons";
import { arcPoints, flattenPath, hasLineIcon, iconPolylines, lineIconCoverage, LINE_ICON_NAMES, pathTokens } from "./motionIcons";
import { iconSlot } from "./motionRaster";

/** Gap #13: line icons (vendored Lucide geometry, stroked in TS). Pure, $0. */
const sum = (a: Float32Array) => a.reduce((s, v) => s + v, 0);

describe("gap #13 line icons", () => {
  it("every shared icon name that is not a filled glyph has line geometry; >= 30 line icons", () => {
    for (const k of MOTION_ICONS) if (!FILLED_ICONS.includes(k)) expect(hasLineIcon(k), k).toBe(true);
    expect(LINE_ICON_NAMES.length).toBeGreaterThanOrEqual(30);
    expect(Object.keys(LUCIDE_SOURCE).sort()).toEqual(Object.keys(LUCIDE_ICONS).sort());
  });

  it("path tokens: packed numbers, exponents, arc flags", () => {
    expect(pathTokens("M1.5.5-2-3l1e1 2")).toEqual(["M", 1.5, 0.5, -2, -3, "l", 10, 2]);
  });

  it("paths: implicit lineto after a moveto, relative commands, H/V, close", () => {
    const [p] = flattenPath("M2 2 4 2v2h-2z");
    expect(p).toEqual([[2, 2], [4, 2], [4, 4], [2, 4], [2, 2]]);
  });

  it("arcs: a half circle passes through the far point and ends exactly on the end point", () => {
    const pts = arcPoints([0, 0], 1, 1, 0, false, true, [2, 0]);
    expect(pts[pts.length - 1]).toEqual([2, 0]);
    const ys = pts.map((q) => q[1]);
    expect(Math.min(...ys)).toBeCloseTo(-1, 1); // sweep=1 in y-down space goes through (1, -1)
    // radius too small is scaled up (SVG rule): still reaches the end
    expect(arcPoints([0, 0], 0.2, 0.2, 0, false, true, [2, 0]).at(-1)).toEqual([2, 0]);
  });

  it("every line icon strokes inside its box, with ink, and no two icons look the same", () => {
    const size = 48;
    const seen = new Map<string, string>();
    for (const name of LINE_ICON_NAMES) {
      const lines = iconPolylines(LUCIDE_ICONS[name]!);
      expect(lines.length, name).toBeGreaterThan(0);
      for (const pl of lines) for (const [x, y] of pl) { expect(x, name).toBeGreaterThanOrEqual(-0.5); expect(x, name).toBeLessThanOrEqual(24.5); expect(y, name).toBeGreaterThanOrEqual(-0.5); expect(y, name).toBeLessThanOrEqual(24.5); }
      const cov = lineIconCoverage(name, size, 8)!;
      const ink = sum(cov) / (size * size);
      expect(ink, name).toBeGreaterThan(0.03); // visible strokes
      expect(ink, name).toBeLessThan(0.5); // line icons, not blobs
      // the 8 px pad stays empty (nothing drawn outside the 24-unit box beyond the stroke's half width)
      for (let i = 0; i < size; i++) { expect(cov[i]!, name).toBe(0); expect(cov[(size - 1) * size + i]!, name).toBe(0); }
      const key = Array.from(cov, (v) => (v > 0.5 ? 1 : 0)).join("");
      expect(seen.has(key), `${name} looks like ${seen.get(key)}`).toBe(false);
      seen.set(key, name);
    }
  });

  it("icon slots: the 5 original glyphs stay filled by default (unchanged), line style draws strokes", () => {
    const bg = [108, 76, 240] as const, fg = [255, 255, 255] as const;
    const filled = iconSlot("check", 40, bg, fg), again = iconSlot("check", 40, bg, fg, "fill"), line = iconSlot("check", 40, bg, fg, "line");
    expect(again.rgba.equals(filled.rgba)).toBe(true);
    expect(line.rgba.equals(filled.rgba)).toBe(false);
    // a line-only icon draws its strokes in either style (no filled version exists)
    const speed = iconSlot("speed", 40, bg, fg);
    expect(speed.rgba.equals(iconSlot("speed", 40, bg, fg, "line").rgba)).toBe(true);
    let white = 0;
    for (let i = 0; i < speed.rgba.length; i += 4) if (speed.rgba[i]! > 200 && speed.rgba[i + 3]! > 200) white++;
    expect(white).toBeGreaterThan(20);
    // unknown name: falls back to the dot, as before
    expect(iconSlot("nope", 40, bg, fg).rgba.equals(iconSlot("dot", 40, bg, fg).rgba)).toBe(true);
  });
});
