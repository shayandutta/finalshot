import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { glassUiLayout, GlassUiItem, hexRgb, liquidGlassLook, MotionScene, motionPalette, type MotionSceneInput } from "@frameloop/shared";
import { brandFontFor } from "./brand";
import { brandFonts } from "./editor";
import { renderScene, sceneLayers } from "./motion";
import { badgePill, glassUiPlan, lensProfile, liquidBody, liquidMaps, liquidShadow, resizeRgba, toggleSwitch } from "./motionGlass";
import { background, blank, depthShapes, glassPanel, iconSlot, type Rgba } from "./motionRaster";
import { rasterizeLine } from "./textRaster";

/**
 * Glass v2 on generated media only (lavfi patterns and TS-drawn backdrops; no downloaded media, no people, no real
 * logos). $0. GLASS_SHEET=<file.png> also renders the contact sheet of the 6 reference compositions (+2) to that path.
 */
const dir = mkdtempSync(join(tmpdir(), "motion-glass-"));
const kit = { colours: { primary: "6c4cf0", secondary: "b9a8ff", text: "1c1a17", bg: "f4f1fb" }, font: "inter-tight" as const };
const W = 1280, H = 720, FPS = 24;
const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex").slice(0, 16);
const png = (img: Rgba, name: string): Buffer => {
  const raw = join(dir, `${name}.rgba`), out = join(dir, `${name}.png`);
  writeFileSync(raw, img.rgba);
  execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "rawvideo", "-pix_fmt", "rgba", "-s", `${img.width}x${img.height}`, "-i", raw, "-frames:v", "1", out]);
  return readFileSync(out);
};
const lavfi = (src: string, name: string): Buffer => { const f = join(dir, `${name}.png`); execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", src, "-frames:v", "1", f]); return readFileSync(f); };
const save = (b: Buffer, name: string) => { const f = join(dir, `${name}.mp4`); writeFileSync(f, b); return f; };
const rgbAt = (file: string, t: number): Uint8Array => new Uint8Array(execFileSync("ffmpeg", ["-v", "error", "-ss", String(t), "-i", file, "-frames:v", "1", "-vf", "format=rgb24", "-f", "rawvideo", "-"], { maxBuffer: 1 << 26 }));
const grayOf = (rgb: Uint8Array) => { const g = new Uint8Array(W * H); for (let i = 0; i < W * H; i++) g[i] = Math.round(0.299 * rgb[i * 3]! + 0.587 * rgb[i * 3 + 1]! + 0.114 * rgb[i * 3 + 2]!); return g; };
const mean = (g: Uint8Array, x0: number, y0: number, w: number, h: number) => { let s = 0; for (let y = y0; y < y0 + h; y++) for (let x = x0; x < x0 + w; x++) s += g[y * W + x]!; return s / (w * h); };
const mad = (a: Uint8Array, b: Uint8Array, x0: number, y0: number, w: number, h: number) => { let s = 0; for (let y = y0; y < y0 + h; y++) for (let x = x0; x < x0 + w; x++) s += Math.abs(a[y * W + x]! - b[y * W + x]!); return s / (w * h); };
/** best (dx, dy) moving the patch at (x, y, s x s) of frame a onto frame b (sum of abs differences, +-r px) */
const shift = (a: Uint8Array, b: Uint8Array, x: number, y: number, s: number, r: number): [number, number] => {
  let best = Infinity, bd: [number, number] = [0, 0];
  for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) {
    let sad = 0;
    for (let j = 0; j < s && sad < best; j++) for (let i = 0; i < s; i++) sad += Math.abs(a[(y + j) * W + x + i]! - b[(y + j + dy) * W + x + i + dx]!);
    if (sad < best) { best = sad; bd = [dx, dy]; }
  }
  return bd;
};
/** the offset d (+-r) at which a 1-px line of frame a (a column at x, rows y..y+len; or a row) best matches frame b shifted by d */
const lineShift = (a: Uint8Array, b: Uint8Array, x: number, y: number, len: number, r: number, column: boolean): number => {
  let best = Infinity, bd = 0;
  for (let d = -r; d <= r; d++) {
    let sad = 0;
    for (let k = 0; k < len; k++) sad += column ? Math.abs(a[(y + k) * W + x]! - b[(y + k) * W + x + d]!) : Math.abs(a[y * W + x + k]! - b[(y + d) * W + x + k]!);
    if (sad < best) { best = sad; bd = d; }
  }
  return bd;
};
const px = (img: Rgba, x: number, y: number) => { const o = (y * img.width + x) * 4; return [img.rgba[o]!, img.rgba[o + 1]!, img.rgba[o + 2]!, img.rgba[o + 3]!] as const; };
/** the gray an RGBA pixel shows over a mid-grey backdrop */
const overGrey = (img: Rgba, x: number, y: number, g = 128) => { const [r, gg, b, a] = px(img, x, y); const k = a / 255; return (0.299 * r + 0.587 * gg + 0.114 * b) * k + g * (1 - k); };

describe("glass v2: liquid glass rasters (pure)", () => {
  it("lens profile: 1 at the rim, 0 past the bezel, falling", () => {
    expect(lensProfile(0, 20)).toBe(1);
    expect(lensProfile(20, 20)).toBe(0);
    expect(lensProfile(30, 20)).toBe(0);
    expect(lensProfile(5, 20)).toBeGreaterThan(lensProfile(10, 20));
  });

  it("displacement maps: still at the centre and outside, strongest at the rim, inward, red bends more than blue", () => {
    const w = 300, h = 160, r = 40;
    const look = liquidGlassLook(W, H, w, h);
    const { x, y } = liquidMaps(w, h, r, look);
    expect([x.width, x.height]).toEqual([w, h]);
    expect(px(x, 150, 80)).toEqual([128, 128, 128, 128]);
    expect(px(y, 150, 80)).toEqual([128, 128, 128, 128]);
    expect(px(x, 0, 0)).toEqual([128, 128, 128, 128]); // outside the rounded corner
    // left rim, mid-height: samples from further right (+x), not vertically; R > G > B
    const [lr, lg, lb, la] = px(x, 1, 80);
    expect(lg - 128).toBeGreaterThanOrEqual(look.strength - 2);
    expect(lr).toBeGreaterThan(lg);
    expect(lb).toBeLessThan(lg);
    expect(la).toBe(128);
    expect(px(y, 1, 80)[1]).toBe(128);
    // right rim: -x; top rim: +y; bottom rim: -y
    expect(px(x, w - 2, 80)[1]).toBeLessThan(128 - look.strength + 3);
    expect(px(y, 150, 1)[1]).toBeGreaterThan(128 + look.strength - 3);
    expect(px(y, 150, h - 2)[1]).toBeLessThan(128 - look.strength + 3);
    // falls off inward: half way through the bezel bends less than at the rim, past the bezel not at all
    expect(px(x, Math.round(look.bezel / 2), 80)[1] - 128).toBeLessThan(lg - 128);
    expect(px(x, look.bezel + 2, 80)[1]).toBe(128);
    // a thick (app icon) tile bends more of its width
    const t = liquidGlassLook(W, H, 180, 180, { thick: true });
    const thick = liquidMaps(180, 180, 40, t).x;
    expect(px(thick, Math.round(180 * 0.2), 90)[1]).toBeGreaterThan(128);
  });

  it("body: brighter rim at the top-left than the bottom-right, a darker bottom-right edge, transparent outside; shadow only outside the panel", () => {
    const w = 300, h = 160, r = 40;
    const look = liquidGlassLook(W, H, w, h);
    const b = liquidBody(w, h, r, look);
    expect(px(b, 0, 0)[3]).toBe(0);
    const top = overGrey(b, 150, 1), bottom = overGrey(b, 150, h - 2), left = overGrey(b, 1, 80), right = overGrey(b, w - 2, 80), centre = overGrey(b, 150, 80);
    expect(top).toBeGreaterThan(bottom + 40);
    expect(left).toBeGreaterThan(right + 30);
    expect(overGrey(b, 150, h - 4)).toBeLessThan(centre); // the darker edge, bottom
    expect(overGrey(b, w - 4, 80)).toBeLessThan(centre); // and right
    const m = 30, s = liquidShadow(w, h, r, m, look);
    expect(px(s, m + 150, m + 80)[3]).toBe(0);
    expect(px(s, m + 150, m + h + 6)[3]).toBeGreaterThan(px(s, m + 150, m - 6)[3]); // falls below (offset down)
  });

  it("components: switch on/off, badge pill, resize keeps the picture", () => {
    const accent = hexRgb("6c4cf0");
    const on = toggleSwitch(60, 36, true, accent, [28, 26, 23]), off = toggleSwitch(60, 36, false, accent, [28, 26, 23]);
    const pad = (on.width - 60) / 2;
    expect(px(on, pad + 6, pad + 18).slice(0, 3)).toEqual([...accent]); // track, left end
    expect(px(on, pad + 60 - 18, pad + 18).slice(0, 3)).toEqual([255, 255, 255]); // knob on the right
    expect(px(off, pad + 18, pad + 18).slice(0, 3)).toEqual([255, 255, 255]); // knob on the left
    expect(px(off, pad + 60 - 8, pad + 18)[3]).toBeLessThan(120); // faint track
    const b = badgePill(68, 40, "ff3b30", "ffffff", null);
    expect(px(b.img, b.pad + 6, b.pad + 20).slice(0, 3)).toEqual([255, 59, 48]);
    expect(b.w).toBeGreaterThan(40);
    const big = blank(40, 40);
    for (let i = 0; i < 40 * 40; i++) { big.rgba[i * 4] = i % 40 < 20 ? 255 : 0; big.rgba[i * 4 + 3] = 255; }
    const small = resizeRgba(big, 10, 10);
    expect(px(small, 2, 5)).toEqual([255, 0, 0, 255]);
    expect(px(small, 8, 5)).toEqual([0, 0, 0, 255]);
  });

  it("glass UI plan: glass on panel items only, maps only for liquid, a badge fits its item's canvas", () => {
    const items = GlassUiItem.array().parse([{ type: "app_icon", glyph: "camera", badge: 68 }, { type: "label", text: "Hi", corner: "tl" }, { type: "badge", count: 3 }, { type: "toggle", label: "Wi-Fi" }]);
    const pal = motionPalette(kit);
    const liquid = glassUiPlan(items, W, H, { glass: "liquid", tone: "light", pal, kit, fonts: null });
    expect(liquid.map((p) => !!p.glass)).toEqual([true, false, false, true]);
    expect(liquid.map((p) => !!p.glass?.maps)).toEqual([true, false, false, true]);
    const blur = glassUiPlan(items, W, H, { glass: "blur", tone: "light", pal, kit, fonts: null });
    expect(blur.map((p) => !!p.glass?.maps)).toEqual([false, false, false, false]);
    expect(liquid[0]!.glass!.sigma).toBeLessThan(liquid[3]!.glass!.sigma); // the icon tile is clear, the toggle frosted
    for (const p of liquid) for (const l of p.layers) {
      expect(l.x).toBeGreaterThanOrEqual(0);
      expect(l.y).toBeGreaterThanOrEqual(0);
      expect(l.x + l.img.width).toBeLessThanOrEqual(p.canvasW);
      expect(l.y + l.img.height).toBeLessThanOrEqual(p.canvasH);
    }
  });
});

describe("glass v2: off by default (existing scenes byte-identical)", () => {
  it("the existing rasters hash as before glass v2 (recorded on this machine before the change)", () => {
    expect(sha(glassPanel(400, 200, 20).img.rgba)).toBe("09a5a5179f0ae2c5");
    expect(sha(glassPanel(400, 200, 20, [255, 255, 255], { top: 0.4, bottom: 0.3 }).img.rgba)).toBe("c65ce63f19fe98ce");
    expect(sha(background(300, 200, "f4f1fb", "eeeeff", "6c4cf0", "b9a8ff").rgba)).toBe("daea6656eea9f8cf");
    expect(sha(iconSlot("check", 40, [1, 2, 3], [200, 200, 200]).rgba)).toBe("24ce96309b573d06");
    expect(sha(iconSlot("cloud", 40, [1, 2, 3], [200, 200, 200]).rgba)).toBe("e08ad41325fe0f3f");
    expect(sha(depthShapes(300, 200, "6c4cf0", "b9a8ff").rgba)).toBe("8a754c426c3c49f4");
  });
  it("existing scenes have no liquid group and no glass v2 effect", () => {
    for (const s of [
      { kind: "card", title: "T", rows: [{ text: "a", icon: "bolt" }] },
      { kind: "card", title: "T", glass: "blur" },
      { kind: "card", title: "T", depth: true },
      { kind: "headline", lines: ["Hi"] },
    ] as MotionSceneInput[]) {
      const r = sceneLayers(MotionScene.parse(s), { width: W, height: H, fps: FPS, audio: false, kit: null }, null);
      for (const l of r.layers) expect(l.group?.liquid).toBeUndefined();
      expect(r.effects ?? []).not.toContain("liquid_glass");
    }
  });
});

const busy = lavfi(`testsrc2=s=${W}x${H}:r=1,noise=alls=40:allf=u`, "busy");
const grey = lavfi(`color=c=0x606060:s=${W}x${H}:r=1`, "grey");
/** blobs a few px across (survive a light frost, unlike per-pixel noise): something to see bend */
const blobs = lavfi(`color=c=gray:s=${W}x${H}:r=1,noise=alls=100:allf=u,gblur=sigma=2.5,eq=contrast=6`, "blobs");

describe("glass v2: ffmpeg on lavfi footage", () => {
  it("refraction displaces the footage near the rim, not at the centre (liquid vs the same glass unbent)", async () => {
    const items = [{ type: "panel", at: { x: 0.5, y: 0.5 }, scale: 1.2 }] as const;
    const render = async (glass: "liquid" | "blur") => save((await renderScene({ kind: "glass_ui", items: [...items], glass, frost: "clear", sec: 2.5 }, { width: W, height: H, fps: FPS, audio: false, kit, footage: { file: blobs, still: true } })).clip, `refr-${glass}`);
    const fl = await render("liquid"), fb = await render("blur");
    const a = grayOf(rgbAt(fl, 2.0)), b = grayOf(rgbAt(fb, 2.0));
    const r = glassUiLayout(W, H, GlassUiItem.array().parse(items))[0]!.rect;
    const look = liquidGlassLook(W, H, r.w, r.h);
    const s = 12, ym = Math.round(r.y + r.h / 2 - s / 2), xm = Math.round(r.x + r.w / 2 - s / 2);
    // near the left rim (inside, the outer third of the bezel) vs the centre
    const rimX = r.x + 3;
    const rimDiff = mad(a, b, rimX, ym, s, s), centreDiff = mad(a, b, xm, ym, s, s);
    expect(rimDiff).toBeGreaterThan(10);
    expect(centreDiff).toBeLessThan(3);
    expect(rimDiff).toBeGreaterThan(centreDiff * 8);
    // a real displacement, inward: a line a third of the bezel inside the left rim shows the footage from several px
    // further right (at the top rim: further down); less further in; none at the centre. 1-px lines because the lens
    // stretches the rim across them (a 2-D block would not match); not right at the rim, where the rim light flattens them.
    const len = Math.round(r.h * 0.3), lenX = Math.round(r.w * 0.3), yc = Math.round(r.y + r.h / 2 - len / 2), R = look.strength + 6;
    const at = (k: number) => Math.round(look.bezel * k);
    const left1 = lineShift(a, b, r.x + at(0.35), yc, len, R, true), left2 = lineShift(a, b, r.x + at(0.75), yc, len, R, true);
    const top1 = lineShift(a, b, Math.round(r.x + r.w / 2 - lenX / 2), r.y + at(0.35), lenX, R, false);
    expect(left1).toBeGreaterThanOrEqual(3);
    expect(left1).toBeLessThanOrEqual(look.strength + 2);
    expect(left2).toBeLessThan(left1);
    expect(top1).toBeGreaterThanOrEqual(3);
    expect(lineShift(a, b, Math.round(r.x + r.w / 2), yc, len, 8, true)).toBe(0);
    expect(shift(a, b, xm, ym, s, 6)).toEqual([0, 0]);
  }, 180_000);

  it("rim light: the top-left rim is brighter than the bottom-right; the bottom-right edge is darker than the body", async () => {
    const items = [{ type: "panel", at: { x: 0.5, y: 0.5 }, scale: 1.2 }] as const;
    const { clip, record } = await renderScene({ kind: "glass_ui", items: [...items], sec: 2.5 }, { width: W, height: H, fps: FPS, audio: false, kit, footage: { file: grey, still: true } });
    expect(record.effects).toEqual(["glass_ui", "liquid_glass", "footage_backdrop"]);
    const g = grayOf(rgbAt(save(clip, "rim"), 2.0));
    const r = glassUiLayout(W, H, GlassUiItem.array().parse(items))[0]!.rect;
    const cx = Math.round(r.x + r.w * 0.3), cw = Math.round(r.w * 0.4), cy = Math.round(r.y + r.h * 0.3), ch = Math.round(r.h * 0.4);
    // the rim band (1-3 px in) for the light; the dark edge is a wider band under the thin bright stroke (5-9 px in)
    const top = mean(g, cx, r.y + 1, cw, 2), bottom = mean(g, cx, r.y + r.h - 3, cw, 2), bottomEdge = mean(g, cx, r.y + r.h - 9, cw, 4);
    const left = mean(g, r.x + 1, cy, 2, ch), right = mean(g, r.x + r.w - 4, cy, 2, ch);
    const body = mean(g, Math.round(r.x + r.w * 0.4), Math.round(r.y + r.h * 0.4), Math.round(r.w * 0.2), Math.round(r.h * 0.2));
    expect(top).toBeGreaterThan(bottom + 30);
    expect(left).toBeGreaterThan(right + 20);
    expect(bottomEdge).toBeLessThan(body - 3);
    expect(body).toBeGreaterThan(0x60 + 10); // the body lifts the footage (tint + brightness)
  }, 120_000);

  it("a toggle's accent track and a badge's red pill render inside their boxes, nowhere else", async () => {
    const items = [{ type: "toggle", label: "Wi-Fi", at: { x: 0.3, y: 0.4 } }, { type: "badge", count: 68, at: { x: 0.7, y: 0.6 } }] as const;
    const { clip, record } = await renderScene({ kind: "glass_ui", items: [...items], sec: 2.5 }, { width: W, height: H, fps: FPS, audio: false, kit, footage: { file: grey, still: true } });
    expect(record.words).toBe(2); // the label and the count
    const rgb = rgbAt(save(clip, "kit"), 2.0);
    const [tg, bd] = glassUiLayout(W, H, GlassUiItem.array().parse(items)).map((p) => p.rect) as [{ x: number; y: number; w: number; h: number }, { x: number; y: number; w: number; h: number }];
    const isAccent = (i: number) => rgb[i * 3 + 2]! > 170 && rgb[i * 3]! < 150 && rgb[i * 3 + 1]! < 120;
    const isRed = (i: number) => rgb[i * 3]! > 190 && rgb[i * 3 + 1]! < 110 && rgb[i * 3 + 2]! < 110;
    const inBox = (x: number, y: number, r: { x: number; y: number; w: number; h: number }, m = 3) => x >= r.x - m && x < r.x + r.w + m && y >= r.y - m && y < r.y + r.h + m;
    let accentIn = 0, accentOut = 0, redIn = 0, redOut = 0;
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const i = y * W + x;
      if (isAccent(i)) { if (inBox(x, y, tg) && x > tg.x + tg.w / 2) accentIn++; else accentOut++; }
      if (isRed(i)) { if (inBox(x, y, bd)) redIn++; else redOut++; }
    }
    expect(accentIn).toBeGreaterThan(200); // the switch track sits in the right half of the toggle
    expect(accentOut).toBe(0);
    expect(redIn).toBeGreaterThan(200);
    expect(redOut).toBe(0);
  }, 120_000);

  it("a liquid card, a glass UI scene with depth and the logo tile render at the film's size and length", async () => {
    const logo = png(logoGlyph(256), "logo");
    for (const [name, scene, foot] of [
      ["card-liquid", { kind: "card", title: "Liquid glass", rows: [{ text: "Bends the light", icon: "sparkles" }], glass: "liquid", depth: true, sec: 3 }, true],
      ["ui-depth", { kind: "glass_ui", items: [{ type: "search" }, { type: "toggle", label: "Bluetooth", on: false }, { type: "app_icon", badge: 3 }], depth: true, tone: "dark", sec: 3 }, false],
    ] as [string, MotionSceneInput, boolean][]) {
      const { clip, record } = await renderScene(scene, { width: W, height: H, fps: FPS, audio: false, kit, logo, ...(foot ? { footage: { file: busy, still: true } } : {}) });
      expect(record.effects).toContain("liquid_glass");
      expect(record.effects).toContain("depth");
      const f = save(clip, name);
      const j = JSON.parse(execFileSync("ffprobe", ["-v", "error", "-show_entries", "stream=width,height:format=duration", "-of", "json", f]).toString()) as { streams: { width: number; height: number }[]; format: { duration: string } };
      expect([j.streams[0]!.width, j.streams[0]!.height]).toEqual([W, H]);
      expect(Math.abs(Number(j.format.duration) - 3)).toBeLessThan(0.15);
    }
  }, 240_000);
});

// ---- generated backdrops for the contact sheet (TS-drawn: no downloaded media) ----

type C3 = [number, number, number];
const lerp = (a: C3, b: C3, t: number): C3 => [0, 1, 2].map((k) => a[k]! + (b[k]! - a[k]!) * t) as C3;
const sm = (e0: number, e1: number, v: number) => { const t = Math.min(1, Math.max(0, (v - e0) / (e1 - e0))); return t * t * (3 - 2 * t); };
function paint(w: number, h: number, f: (x: number, y: number) => C3): Rgba {
  const img = blank(w, h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const c = f(x, y), o = (y * w + x) * 4; img.rgba[o] = Math.round(c[0]); img.rgba[o + 1] = Math.round(c[1]); img.rgba[o + 2] = Math.round(c[2]); img.rgba[o + 3] = 255; }
  return img;
}
const segDist = (px: number, py: number, ax: number, ay: number, bx: number, by: number) => { const dx = bx - ax, dy = by - ay; const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy))); return Math.hypot(px - ax - t * dx, py - ay - t * dy); };
/** abstract glossy blue capsules on deep blue */
const blueShapes = () => {
  const caps = [[0.12, 0.2, 0.5, 0.75, 0.12], [0.55, -0.05, 0.95, 0.45, 0.14], [0.7, 0.6, 1.05, 1.05, 0.1], [-0.05, 0.85, 0.35, 0.55, 0.08], [0.38, 0.95, 0.62, 0.62, 0.06]];
  return paint(W, H, (x, y) => {
    let c = lerp([6, 18, 60], [18, 60, 170], y / H);
    caps.forEach(([ax, ay, bx, by, r], i) => {
      const d = segDist(x / W, y / H * (H / W), ax!, ay! * (H / W), bx!, by! * (H / W)) / r!;
      if (d < 1.05) {
        const k = 1 - sm(0.97, 1.03, d), shade = 1 - d;
        const base = lerp([20, 90, 230], [120, 200, 255], i % 2 ? 0.3 : 0.6);
        let s = lerp(lerp([10, 40, 140], base, Math.min(1, shade * 2.2)), [235, 248, 255], sm(0.55, 0.95, shade) * 0.6);
        s = lerp(s, [255, 255, 255], Math.max(0, 1 - Math.abs(d - 0.75) / 0.06) * 0.35);
        c = lerp(c, s, k);
      }
    });
    return c;
  });
};
/** a big soft orange metaball blob on warm off-white */
const orangeBlob = () => paint(W, H, (x, y) => {
  const balls = [[0.5, 0.48, 0.2], [0.62, 0.38, 0.14], [0.4, 0.6, 0.13], [0.58, 0.64, 0.1]];
  let f = 0;
  for (const [bx, by, r] of balls) f += (r! * W) ** 2 / ((x - bx! * W) ** 2 + (y - by! * H) ** 2 + 1);
  const k = sm(0.9, 1.1, f);
  const orange = lerp([255, 150, 40], [240, 70, 10], Math.min(1, (y / H) * 1.2));
  const bg = lerp([246, 242, 236], [232, 226, 218], y / H);
  return lerp(bg, lerp(orange, [255, 200, 120], sm(1.2, 4, f) * 0.25), k);
});
/** a street: sky, buildings with window grids, a road with lane marks (sharp lines to show the bending) */
const street = () => {
  const blds = [[0, 0.18, 0.16, [120, 110, 105]], [0.16, 0.3, 0.12, [170, 150, 130]], [0.28, 0.1, 0.14, [90, 100, 120]], [0.42, 0.25, 0.16, [200, 185, 160]], [0.58, 0.05, 0.13, [110, 120, 135]], [0.71, 0.22, 0.15, [160, 120, 100]], [0.86, 0.14, 0.14, [95, 95, 110]]] as const;
  return paint(W, H, (x, y) => {
    const u = x / W, v = y / H;
    if (v > 0.7) {
      const road: C3 = [58, 60, 66];
      const lane = Math.abs(u - 0.5 - (v - 0.7) * 0.0) < 0.004 + (v - 0.7) * 0.03 && Math.floor(v * 40) % 2 === 0;
      if (v < 0.73) return [190, 188, 182];
      return lane ? [240, 240, 235] : road;
    }
    for (const [bx, top, bw, col] of blds) if (u >= bx && u < bx + bw && v >= top) {
      const wx = ((u - bx) * W) % 28, wy = ((v - top) * H) % 34;
      const win = wx > 7 && wx < 21 && wy > 8 && wy < 24 && (u - bx) * W > 10 && (bx + bw - u) * W > 10;
      return win ? [230, 236, 245] : [col[0], col[1], col[2]];
    }
    return lerp([120, 175, 245], [215, 232, 252], v / 0.7);
  });
};
/** a beach: sky, sun, sea with wave bands, foam, sand */
const beach = () => paint(W, H, (x, y) => {
  const u = x / W, v = y / H;
  if (v < 0.48) { const sun = 1 - sm(0.05, 0.07, Math.hypot(u - 0.78, (v - 0.18) * (H / W))); return lerp(lerp([60, 150, 240], [190, 228, 255], v / 0.48), [255, 246, 210], sun); }
  if (v < 0.68) { const t = (v - 0.48) / 0.2; const wave = 0.5 + 0.5 * Math.sin(u * 40 + v * 300); return lerp(lerp([20, 90, 170], [40, 190, 200], t), [220, 245, 250], wave * 0.12 * t); }
  if (v < 0.71) return lerp([245, 250, 250], [235, 225, 200], (v - 0.68) / 0.03);
  return lerp([238, 214, 168], [222, 190, 140], (v - 0.71) / 0.29);
});
/** a phone (dark body, colourful screen with an app grid) on a soft background */
const phone = () => {
  const pw = W * 0.24, ph = H * 0.88, px0 = (W - pw) / 2, py0 = (H - ph) / 2, rr = pw * 0.16, bez = pw * 0.045;
  const sdf = (x: number, y: number, X: number, Y: number, w: number, h: number, r: number) => { const qx = Math.abs(x - X - w / 2) - (w / 2 - r), qy = Math.abs(y - Y - h / 2) - (h / 2 - r); return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r; };
  return paint(W, H, (x, y) => {
    let c = lerp([233, 228, 255], [196, 214, 255], y / H);
    const body = sdf(x, y, px0, py0, pw, ph, rr);
    if (body < 1) c = lerp(c, [22, 22, 28], Math.min(1, 1 - body));
    const sx = px0 + bez, sy = py0 + bez, sw = pw - bez * 2, sh = ph - bez * 2;
    const scr = sdf(x, y, sx, sy, sw, sh, rr - bez);
    if (scr < 1) {
      let s = lerp(lerp([255, 140, 120], [123, 92, 255], (y - sy) / sh), [60, 200, 255], Math.max(0, (x - sx) / sw - 0.5));
      const gx = (x - sx - sw * 0.1) / (sw * 0.8 / 4), gy = (y - sy - sh * 0.12) / (sw * 0.8 / 4);
      if (gx >= 0 && gx < 4 && gy >= 0 && gy < 5) { const fx = gx % 1, fy = gy % 1; if (sdf(fx, fy, 0.14, 0.14, 0.72, 0.72, 0.18) < 0) s = lerp(s, [255, 255, 255], 0.55); }
      c = lerp(c, s, Math.min(1, 1 - scr));
    }
    return c;
  });
};
/** a generic logo glyph (not a real logo): a white ring with a dot on its orbit */
function logoGlyph(n: number): Rgba {
  const img = blank(n, n);
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    const d = Math.hypot(x + 0.5 - n * 0.46, y + 0.5 - n * 0.54);
    const ring = Math.min(1, Math.max(0, n * 0.07 - Math.abs(d - n * 0.3)));
    const dot = Math.min(1, Math.max(0, n * 0.1 - Math.hypot(x + 0.5 - n * 0.76, y + 0.5 - n * 0.24)));
    const a = Math.max(ring, dot), o = (y * n + x) * 4;
    img.rgba[o] = 255; img.rgba[o + 1] = 255; img.rgba[o + 2] = 255; img.rgba[o + 3] = Math.round(a * 255);
  }
  return img;
}

describe.runIf(!!process.env.GLASS_SHEET)("glass v2: contact sheet of the reference compositions (GLASS_SHEET)", () => {
  it("renders the frames and the sheet", async () => {
    const out = process.env.GLASS_SHEET!;
    mkdirSync(dirname(out), { recursive: true });
    const logo = png(logoGlyph(256), "logo");
    const iridescent = lavfi(`gradients=s=${W}x${H}:c0=0xff6ec7:c1=0x7b5cff:c2=0x31d7ff:c3=0xffe86b:c4=0xff7a59:nb_colors=5:type=spiral:seed=7:speed=0.01,gblur=sigma=40,eq=saturation=1.3`, "irid");
    const comps: [string, Buffer, MotionSceneInput, number][] = [
      ["1 frosted card over abstract blue glass shapes", png(blueShapes(), "blue"), { kind: "glass_ui", items: [{ type: "panel", title: "Liquid Glass", text: "Light bends at the rim and frosts through the body.", at: { x: 0.5, y: 0.52 }, scale: 1.3 }, { type: "label", text: "Glass v2", corner: "tl" }, { type: "label", text: "No. 01", corner: "tr" }, { type: "label", text: "Studio", corner: "bl" }, { type: "label", text: "2026", corner: "br" }], sec: 3.2 }, 2.2],
      ["2 frosted phone-shaped card over an orange blob", png(orangeBlob(), "orange"), { kind: "glass_ui", items: [{ type: "panel", shape: "tall", title: "Today", text: "3 tasks left. Focus time at 4 pm.", at: { x: 0.5, y: 0.5 }, scale: 1.05 }], sec: 3.2 }, 2.2],
      ["3 control-centre tiles over an iridescent gradient (tone dark)", iridescent, { kind: "glass_ui", tone: "dark", items: [{ type: "toggle", label: "Wi-Fi", icon: "wifi" }, { type: "toggle", label: "Airplane", icon: "rocket", on: false }, { type: "widget", title: "Music", value: "Lo-fi", subtitle: "Now playing", icon: "music" }, { type: "app_icon", glyph: "camera" }, { type: "button", label: "Focus", icon: "clock", filled: true }, { type: "app_icon", glyph: "settings" }], sec: 3.2 }, 2.2],
      ["4 thick liquid icon tile + blue 68 badge over a street", png(street(), "street"), { kind: "glass_ui", items: [{ type: "app_icon", glyph: "logo", badge: 68, badgeColour: "blue", at: { x: 0.5, y: 0.5 }, scale: 1.9 }], sec: 3.2 }, 2.2],
      ["5 floating widgets over a beach", png(beach(), "beach"), { kind: "glass_ui", items: [{ type: "stat", title: "Balance", value: "$4,280", bars: [3, 5, 2, 6, 4, 7, 5] }, { type: "widget", title: "Cycling", value: "12.4 km", subtitle: "Today", icon: "trending" }, { type: "chat", text: "See you at the beach!", badge: 68 }, { type: "search" }], sec: 3.2 }, 2.2],
      ["6 panels with toggles + search in front of a phone (depth)", png(phone(), "phone"), { kind: "glass_ui", depth: true, items: [{ type: "toggle", label: "Wi-Fi", icon: "wifi", at: { x: 0.22, y: 0.32 } }, { type: "toggle", label: "Bluetooth", on: false, at: { x: 0.22, y: 0.5 }, plane: "mid" }, { type: "search", at: { x: 0.78, y: 0.3 }, plane: "mid" }, { type: "button", label: "Connect", filled: true, at: { x: 0.78, y: 0.48 } }, { type: "widget", title: "Battery", value: "86%", subtitle: "2 h to full", icon: "battery", at: { x: 0.78, y: 0.72 } }], sec: 3.2 }, 2.2],
      ["7 liquid card (card glass: liquid) over the street", png(street(), "street2"), { kind: "card", title: "Liquid glass", rows: [{ text: "Bends the street behind it", icon: "sparkles" }, { text: "Lit from the top left", icon: "star" }], glass: "liquid", iconStyle: "line", sec: 3.2 }, 2.2],
      ["8 the beach widgets with glass: blur (gap #13 look) to compare", png(beach(), "beach2"), { kind: "glass_ui", glass: "blur", items: [{ type: "stat", title: "Balance", value: "$4,280", bars: [3, 5, 2, 6, 4, 7, 5] }, { type: "widget", title: "Cycling", value: "12.4 km", subtitle: "Today", icon: "trending" }, { type: "chat", text: "See you at the beach!", badge: 68 }, { type: "search" }], sec: 3.2 }, 2.2],
    ];
    const tw = 960, th = 540, cap = 40, cols = 2, rows = Math.ceil(comps.length / cols);
    const sheet = blank(tw * cols, (th + cap) * rows);
    sheet.rgba.fill(17);
    for (let i = 3; i < sheet.rgba.length; i += 4) sheet.rgba[i] = 255;
    const fontFile = brandFontFor("inter-tight");
    const fonts = fontFile ? brandFonts(fontFile) : [];
    for (let i = 0; i < comps.length; i++) {
      const [title, bg, scene, t] = comps[i]!;
      const { clip } = await renderScene(scene, { width: W, height: H, fps: FPS, audio: false, kit, logo, footage: { file: bg, still: true } });
      const f = save(clip, `sheet${i}`);
      execFileSync("ffmpeg", ["-v", "error", "-y", "-ss", String(t), "-i", f, "-frames:v", "1", join(dirname(out), `glass-${i + 1}.png`)]);
      const raw = new Uint8Array(execFileSync("ffmpeg", ["-v", "error", "-ss", String(t), "-i", f, "-frames:v", "1", "-vf", `scale=${tw}:${th}:flags=area,format=rgba`, "-f", "rawvideo", "-"], { maxBuffer: 1 << 26 }));
      const ox = (i % cols) * tw, oy = Math.floor(i / cols) * (th + cap);
      for (let y = 0; y < th; y++) Buffer.from(raw.buffer, raw.byteOffset + y * tw * 4, tw * 4).copy(sheet.rgba, ((oy + y) * sheet.width + ox) * 4);
      const label = fonts.length ? rasterizeLine(title, fonts, 22, tw - 24, [235, 235, 235]) : null;
      if (label) for (let y = 0; y < label.height; y++) for (let x = 0; x < label.width; x++) {
        const s = (y * label.width + x) * 4, a = label.rgba[s + 3]! / 255, d = ((oy + th + 8 + y) * sheet.width + ox + 12 + x) * 4;
        for (let k = 0; k < 3; k++) sheet.rgba[d + k] = Math.round(label.rgba[s + k]! * a + sheet.rgba[d + k]! * (1 - a));
      }
    }
    writeFileSync(out, png(sheet, "sheet"));
    expect(readFileSync(out).length).toBeGreaterThan(10_000);
  }, 600_000);
});
