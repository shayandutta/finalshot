import { describe, expect, it } from "vitest";
import { contrastRatio } from "./brandKit";
import { badgeColours, blurGlassLook, cameraAt, cardLayout, DEPTH, depthOffset, depthTravel, FILLED_ICONS, glassInk, glassItemSize, glassUiLayout, GlassUiItem, headlineLayout, liquidGlassLook, MOTION_ICONS, motionAspectOf, motionPalette, motionZone, MotionScene, planGraphicsOf, splitLayout, stingLayout, type GlassUiItem as Item } from "./motionGraphics";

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

describe("glass v2: liquid glass + the glass UI kit (pure)", () => {
  it("schemas: card glass liquid, glass_ui defaults and limits, plan.graphics accepts it; old scenes unchanged", () => {
    expect(MotionScene.parse({ kind: "card", title: "T", glass: "liquid" })).toMatchObject({ glass: "liquid" });
    expect("glass" in MotionScene.parse({ kind: "card", title: "T" })).toBe(false);
    const g = MotionScene.parse({ kind: "glass_ui", items: [{ type: "toggle", label: "Wi-Fi" }, { type: "app_icon" }, { type: "chat", text: "On my way", badge: 68 }] });
    expect(g).toMatchObject({ kind: "glass_ui", glass: "liquid", tone: "light", sec: 3.5, items: [{ on: true }, { glyph: "logo", badgeColour: "red" }, { badgeColour: "red" }] });
    expect(() => MotionScene.parse({ kind: "glass_ui", items: [] })).toThrow();
    expect(() => MotionScene.parse({ kind: "glass_ui", items: Array.from({ length: 9 }, () => ({ type: "search" })) })).toThrow();
    expect(() => MotionScene.parse({ kind: "glass_ui", items: [{ type: "hologram" }] })).toThrow();
    expect(() => MotionScene.parse({ kind: "glass_ui", items: [{ type: "stat", title: "a", value: "1", bars: [1] }] })).toThrow();
    expect(planGraphicsOf({ graphics: [{ afterShotId: "s1", scene: { kind: "glass_ui", items: [{ type: "search" }] } }] }).graphics).toHaveLength(1);
  });

  it("liquid look: thick glass bends more over a wider bezel and is clearer; displacement fits the 8-bit map", () => {
    const thin = liquidGlassLook(1280, 720, 400, 200), thick = liquidGlassLook(1280, 720, 200, 200, { thick: true });
    expect(thick.bezel / 200).toBeGreaterThan(thin.bezel / 200);
    expect(thick.strength / 200).toBeGreaterThan(thin.strength / 200);
    expect(thick.sigma).toBeLessThan(thin.sigma);
    expect(liquidGlassLook(4000, 4000, 4000, 4000, { thick: true }).strength).toBeLessThanOrEqual(100);
    expect(liquidGlassLook(1280, 720, 400, 200, { tone: "dark" }).fill).not.toBe("ffffff");
  });

  it("text on glass and on badges is contrast-checked (>= 3:1 over the tone's backdrop range)", () => {
    const light = glassInk("light"), dark = glassInk("dark");
    expect(light.ratio).toBeGreaterThanOrEqual(3);
    expect(dark.ratio).toBeGreaterThanOrEqual(3);
    expect(contrastRatio(light.hex, "ffffff")).toBeGreaterThan(contrastRatio(dark.hex, "ffffff"));
    for (const c of ["red", "blue", "green", "accent"] as const) expect(badgeColours(c).ratio).toBeGreaterThanOrEqual(3);
    expect(badgeColours("red").text).toBe("ffffff");
  });

  it("layout: auto items inside the safe zone and never overlapping; labels in their corners; `at` honoured", () => {
    const items: Item[] = GlassUiItem.array().parse([
      { type: "stat", title: "Balance", value: "$4,200", bars: [3, 5, 2, 6, 4] }, { type: "widget", title: "Cycling", value: "12.4 km" },
      { type: "chat", text: "See you at the beach", badge: 68 }, { type: "search" }, { type: "toggle", label: "Wi-Fi" }, { type: "app_icon" },
      { type: "label", text: "Glass", corner: "tl" }, { type: "label", text: "2026", corner: "br" },
    ]);
    for (const [W, H] of SIZES) {
      const placed = glassUiLayout(W, H, items);
      expect(placed).toHaveLength(items.length);
      const z = motionZone(W, H);
      for (const p of placed) expect(inside(p.rect, W, H)).toBe(true);
      const auto = placed.filter((p) => items[p.index]!.type !== "label");
      for (const a of auto) for (const b of auto) if (a !== b) {
        const apart = a.rect.x + a.rect.w <= b.rect.x || b.rect.x + b.rect.w <= a.rect.x || a.rect.y + a.rect.h <= b.rect.y || b.rect.y + b.rect.h <= a.rect.y;
        expect(apart).toBe(true);
      }
      expect(placed[6]!.rect).toMatchObject({ x: z.x, y: z.y });
      expect(placed[7]!.rect.x + placed[7]!.rect.w).toBe(z.x + z.w);
      expect(placed[7]!.rect.y + placed[7]!.rect.h).toBe(z.y + z.h);
      if (motionAspectOf(W, H) === "9:16") expect(new Set(auto.map((p) => Math.round(p.rect.x + p.rect.w / 2))).size).toBeLessThanOrEqual(2); // 1-2 columns on 9:16
      // two planes alternate between columns (depth), unless set
      expect(new Set(auto.map((p) => p.plane)).size).toBeGreaterThanOrEqual(motionAspectOf(W, H) === "9:16" ? 1 : 2);
    }
    const one = glassUiLayout(1280, 720, GlassUiItem.array().parse([{ type: "app_icon", at: { x: 0.5, y: 0.5 }, plane: "far" }]))[0]!;
    const s = glassItemSize(GlassUiItem.parse({ type: "app_icon" }), 1280, 720);
    expect(one).toMatchObject({ plane: "far", rect: { x: Math.round(640 - s.w / 2), y: Math.round(360 - s.h / 2), w: s.w, h: s.h } });
    // scale and badge width
    expect(glassItemSize(GlassUiItem.parse({ type: "widget", title: "a", value: "b", scale: 2 }), 1280, 720).w).toBe(2 * glassItemSize(GlassUiItem.parse({ type: "widget", title: "a", value: "b" }), 1280, 720).w);
    const tall = glassItemSize(GlassUiItem.parse({ type: "panel", shape: "tall" }), 1280, 720);
    expect(tall.h).toBeGreaterThan(tall.w * 1.5); // phone-shaped
    expect(glassItemSize(GlassUiItem.parse({ type: "badge", count: 1234 }), 1280, 720).w).toBeGreaterThan(glassItemSize(GlassUiItem.parse({ type: "badge", count: 6 }), 1280, 720).w);
  });
});
