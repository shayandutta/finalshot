import { describe, expect, it } from "vitest";
import { contrastRatio } from "./brandKit";
import { blurGlassLook, cameraAt, cardLayout, DEPTH, depthOffset, depthTravel, FILLED_ICONS, headlineLayout, MOTION_ICONS, motionAspectOf, motionPalette, motionZone, MotionScene, planGraphicsOf, splitLayout, stingLayout } from "./motionGraphics";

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

describe("gap #13 depth, blur glass, icons (pure)", () => {
  it("new fields are optional and absent by default (old plans parse to the same objects)", () => {
    const card = MotionScene.parse({ kind: "card", title: "This week", rows: [{ text: "12 hours saved" }] });
    expect(card).toEqual({ kind: "card", title: "This week", rows: [{ text: "12 hours saved", icon: "check" }], from: "bottom", sec: 3 });
    expect(Object.keys(MotionScene.parse({ kind: "headline", lines: ["Hi"] }))).not.toContain("depth");
    expect(Object.keys(MotionScene.parse({ kind: "split", lines: ["Hi"] }))).not.toContain("depth");
    const on = MotionScene.parse({ kind: "card", title: "T", glass: "blur", depth: true, iconStyle: "line", rows: [{ text: "Fast", icon: "speed" }] });
    expect(on).toMatchObject({ glass: "blur", depth: true, iconStyle: "line" });
    expect(MotionScene.safeParse({ kind: "card", title: "T", glass: "frosty" }).success).toBe(false);
  });
  it("at least 30 line icons beyond the 5 filled glyphs, covering the common ad features", () => {
    expect(MOTION_ICONS.length - FILLED_ICONS.length).toBeGreaterThanOrEqual(30);
    for (const k of ["speed", "security", "battery", "cloud", "chat", "camera", "location", "money", "calendar", "heart", "star", "check", "gift", "cart", "delivery", "leaf", "globe", "lock", "user", "team", "chart", "bolt", "music", "play", "wifi", "phone", "mail", "search", "settings", "shield"]) expect(MOTION_ICONS).toContain(k);
    expect(new Set(MOTION_ICONS).size).toBe(MOTION_ICONS.length);
  });
  it("camera: eased -1 -> +1, at rest at both ends, monotonic", () => {
    expect(cameraAt(0, 3)).toBe(-1);
    expect(cameraAt(3, 3)).toBe(1);
    expect(cameraAt(1.5, 3)).toBeCloseTo(0);
    expect(cameraAt(9, 3)).toBe(1);
    let prev = -2;
    for (let t = 0; t <= 3; t += 0.1) { const c = cameraAt(t, 3); expect(c).toBeGreaterThanOrEqual(prev); prev = c; }
    // eased: slow at the ends, fast in the middle
    expect(cameraAt(0.15, 3) - cameraAt(0, 3)).toBeLessThan(cameraAt(1.575, 3) - cameraAt(1.425, 3));
  });
  it("parallax: nearer layers travel further (far < mid < near < fore), against the camera, with a vertical share", () => {
    const tr = depthTravel(1280);
    expect(tr.far).toBeLessThan(tr.mid);
    expect(tr.mid).toBeLessThan(tr.near);
    expect(tr.near).toBeLessThan(tr.fore);
    for (const k of ["far", "mid", "near", "fore"] as const) {
      const a = depthOffset(k, 0, 3, 1280), b = depthOffset(k, 3, 3, 1280);
      expect(a.x - b.x).toBeCloseTo(tr[k]);
      expect(b.x).toBeLessThan(0); // the camera moves right: the world moves left
      expect(b.y / b.x).toBeCloseTo(DEPTH.vertical);
    }
    // the content plane stays inside a few % of the frame (the safe zones keep their margin)
    expect(tr.near / 1280).toBeLessThan(0.07);
  });
  it("blur glass look: radius scales with the frame, lighter fill than the solid panel", () => {
    const a = blurGlassLook(1280, 720), b = blurGlassLook(1920, 1080);
    expect(b.sigma).toBeGreaterThan(a.sigma);
    expect(a.sigma).toBeGreaterThanOrEqual(4);
    expect(a.fillTop).toBeLessThan(0.66);
    expect(a.fillBottom).toBeLessThan(a.fillTop);
  });
});
