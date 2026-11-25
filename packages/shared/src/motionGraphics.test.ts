import { describe, expect, it } from "vitest";
import { contrastRatio } from "./brandKit";
import { cardLayout, headlineLayout, motionAspectOf, motionPalette, motionZone, MotionScene, planGraphicsOf, splitLayout, stingLayout } from "./motionGraphics";

const SIZES: [number, number][] = [[1280, 720], [720, 1280], [720, 720], [960, 720], [1280, 536]];
const inside = (r: { x: number; y: number; w: number; h: number }, W: number, H: number) => {
  const z = motionZone(W, H);
  return r.x >= z.x - 1 && r.y >= z.y - 1 && r.x + r.w <= z.x + z.w + 1 && r.y + r.h <= z.y + z.h + 1;
};

describe("gap #9 motion-graphics scenes", () => {
  it("schemas: defaults, limits, discriminated by kind", () => {
    const h = MotionScene.parse({ kind: "headline", lines: ["Ship faster"] });
    expect(h).toMatchObject({ kind: "headline", sec: 2.5 });
    const c = MotionScene.parse({ kind: "card", title: "Your week", rows: [{ text: "3 hours saved" }] });
    expect(c).toMatchObject({ from: "bottom", rows: [{ icon: "check" }] });
    expect(() => MotionScene.parse({ kind: "headline", lines: ["a", "b", "c"] })).toThrow();
    expect(() => MotionScene.parse({ kind: "card", title: "x", rows: [1, 2, 3, 4].map((i) => ({ text: `r${i}` })) })).toThrow();
    expect(() => MotionScene.parse({ kind: "headline", lines: ["x"], sec: 20 })).toThrow();
  });

  it("plan.graphics: absent / empty -> []; exactly one of afterShotId / atEnd; invalid -> [] with a reason", () => {
    expect(planGraphicsOf({})).toEqual({ graphics: [] });
    expect(planGraphicsOf(null)).toEqual({ graphics: [] });
    expect(planGraphicsOf({ graphics: [] })).toEqual({ graphics: [] });
    const ok = planGraphicsOf({ graphics: [{ afterShotId: "s2", scene: { kind: "headline", lines: ["Hi"] } }, { atEnd: true, scene: { kind: "logo_sting" } }] });
    expect(ok.graphics).toHaveLength(2);
    expect(ok.graphics[0]!.transition).toBe("dissolve");
    const both = planGraphicsOf({ graphics: [{ afterShotId: "s2", atEnd: true, scene: { kind: "logo_sting" } }] });
    expect(both.graphics).toEqual([]);
    expect(both.invalid).toMatch(/exactly one/);
  });

  it("aspect families and safe zones (9:16 keeps clear of the platform UI)", () => {
    expect(SIZES.map(([w, h]) => motionAspectOf(w, h))).toEqual(["16:9", "9:16", "1:1", "4:3", "2.39:1"]);
    const tall = motionZone(720, 1280);
    expect(tall.y).toBe(Math.round(1280 * 0.12));
    expect(tall.y + tall.h).toBe(Math.round(1280 * 0.12) + Math.round(1280 * 0.58));
  });

  it("every layout stays inside the safe zone at every aspect", () => {
    for (const [W, H] of SIZES) {
      const c = cardLayout(W, H, 3);
      expect(inside(c.panel, W, H)).toBe(true);
      const s = splitLayout(W, H, "right");
      expect(inside(s.footage, W, H) && inside(s.text, W, H)).toBe(true);
      expect(s.stacked).toBe(H >= W * 0.87);
      const g = stingLayout(W, H, true);
      expect(inside(g.logo, W, H)).toBe(true);
      const hl = headlineLayout(W, H, 2);
      expect(hl.px).toBeGreaterThan(20);
      expect(hl.maxW).toBeLessThanOrEqual(W);
    }
    // the split puts the footage on the asked side when side by side
    expect(splitLayout(1280, 720, "left").footage.x).toBeLessThan(splitLayout(1280, 720, "left").text.x);
    expect(splitLayout(1280, 720, "right").footage.x).toBeGreaterThan(splitLayout(1280, 720, "right").text.x);
  });

  it("palette: defaults without a kit; every text colour reads (>= 3:1) on what it sits on", () => {
    for (const kit of [null, { colours: { primary: "ffee00", secondary: "ffffff", text: "fafafa", bg: "ffffff" } }, { colours: { primary: "222222", secondary: "333333", text: "111111", bg: "000000" } }]) {
      const p = motionPalette(kit);
      expect(contrastRatio(p.text, p.bg)).toBeGreaterThanOrEqual(3);
      expect(contrastRatio(p.cardText, p.glass)).toBeGreaterThanOrEqual(3);
      expect(contrastRatio(p.onPrimary, p.primary)).toBeGreaterThanOrEqual(3);
    }
    expect(motionPalette().primary).toBe("6c4cf0");
  });
});
