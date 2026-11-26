/**
 * Ads gap #9: the still layers of a motion-graphics scene as RGBA rasters, in plain TypeScript (no image library, no
 * new dependency): the background (gradient + soft colour blobs), the rounded "glass" panel (signed-distance fill,
 * edge, soft shadow), icon slots, masks, and words of text (textRaster.ts with the brand font). ffmpeg animates them
 * (motion.ts). Pure.
 */
import { hexRgb } from "@frameloop/shared";
import { hasLineIcon, lineIconCoverage } from "./motionIcons";
import { fillPolygons, rasterizeLine, type Font } from "./textRaster";

export interface Rgba { width: number; height: number; rgba: Buffer }
type Rgb = readonly [number, number, number];

export const blank = (width: number, height: number): Rgba => ({ width: Math.max(1, Math.round(width)), height: Math.max(1, Math.round(height)), rgba: Buffer.alloc(Math.max(1, Math.round(width)) * Math.max(1, Math.round(height)) * 4) });

/** Straight-alpha "over": `src` onto `dst` at (x, y), with an extra opacity. */
export function blit(dst: Rgba, src: Rgba, x: number, y: number, opacity = 1): void {
  x = Math.round(x); y = Math.round(y);
  for (let sy = 0; sy < src.height; sy++) {
    const dy = y + sy;
    if (dy < 0 || dy >= dst.height) continue;
    for (let sx = 0; sx < src.width; sx++) {
      const dx = x + sx;
      if (dx < 0 || dx >= dst.width) continue;
      const s = (sy * src.width + sx) * 4, d = (dy * dst.width + dx) * 4;
      const a = (src.rgba[s + 3]! / 255) * opacity;
      if (!a) continue;
      const b = dst.rgba[d + 3]! / 255, out = a + b * (1 - a);
      for (let k = 0; k < 3; k++) dst.rgba[d + k] = Math.round((src.rgba[s + k]! * a + dst.rgba[d + k]! * b * (1 - a)) / out);
      dst.rgba[d + 3] = Math.round(out * 255);
    }
  }
}

/** Signed distance from (px, py) to a rounded rectangle (negative inside). */
export function roundedRectSdf(px: number, py: number, x: number, y: number, w: number, h: number, r: number): number {
  const cx = x + w / 2, cy = y + h / 2;
  const qx = Math.abs(px - cx) - (w / 2 - r), qy = Math.abs(py - cy) - (h / 2 - r);
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;
}

const smooth = (e0: number, e1: number, v: number) => { const t = Math.min(1, Math.max(0, (v - e0) / (e1 - e0))); return t * t * (3 - 2 * t); };

/**
 * The glass panel, `w` x `h` plus a margin for its shadow (the panel sits at (margin, margin)): white fill at ~62%
 * (a little brighter at the top), a bright 1.5 px edge, a soft drop shadow. Returns the raster and the margin.
 * `fill` (gap #13 blur-behind glass) sets the fill's alpha top -> bottom; absent = the original 0.66 -> 0.56.
 */
export function glassPanel(w: number, h: number, radius: number, tint: Rgb = [255, 255, 255], fill?: { top: number; bottom: number }): { img: Rgba; margin: number } {
  const blur = Math.max(6, Math.round(Math.min(w, h) * 0.06));
  const margin = blur * 2;
  const img = blank(w + margin * 2, h + margin * 2);
  const off = Math.round(blur * 0.5);
  for (let py = 0; py < img.height; py++) for (let px = 0; px < img.width; px++) {
    const d = roundedRectSdf(px + 0.5, py + 0.5, margin, margin, w, h, radius);
    const ds = roundedRectSdf(px + 0.5, py + 0.5 - off, margin, margin, w, h, radius);
    const shadow = 0.16 * (1 - smooth(-blur, blur, ds));
    const cover = Math.min(1, Math.max(0, 0.5 - d));
    const edge = Math.min(1, Math.max(0, 1 - Math.abs(d + 1) / 1.2)) * 0.9;
    const fillA = fill ? fill.top + (fill.bottom - fill.top) * ((py - margin) / h) : 0.66 - 0.1 * ((py - margin) / h);
    // layer: shadow (dark), then the fill, then the edge
    let r = 20, g = 18, b = 30, a = shadow * (1 - cover);
    const over = (cr: number, cg: number, cb: number, ca: number) => {
      if (ca <= 0) return;
      const out = ca + a * (1 - ca);
      r = (cr * ca + r * a * (1 - ca)) / out; g = (cg * ca + g * a * (1 - ca)) / out; b = (cb * ca + b * a * (1 - ca)) / out; a = out;
    };
    over(tint[0], tint[1], tint[2], cover * fillA);
    over(255, 255, 255, edge * cover);
    const o = (py * img.width + px) * 4;
    img.rgba[o] = Math.round(r); img.rgba[o + 1] = Math.round(g); img.rgba[o + 2] = Math.round(b); img.rgba[o + 3] = Math.round(Math.min(1, a) * 255);
  }
  return { img, margin };
}

/** A rounded-rectangle mask (gray, 0..255) for alphamerge: rounded corners on live footage. */
export function roundedMask(w: number, h: number, radius: number): Buffer {
  const out = Buffer.alloc(w * h);
  for (let py = 0; py < h; py++) for (let px = 0; px < w; px++) out[py * w + px] = Math.round(Math.min(1, Math.max(0, 0.5 - roundedRectSdf(px + 0.5, py + 0.5, 0, 0, w, h, radius))) * 255);
  return out;
}

/**
 * The scene background, `w` x `h` (made a little larger than the frame so ffmpeg can drift it): a vertical gradient
 * bg -> bg2 and two soft blobs of the primary / secondary colour (the lavender light of reference ad A).
 */
export function background(w: number, h: number, bg: string, bg2: string, primary: string, secondary: string): Rgba {
  const img = blank(w, h);
  const [a, b, p, s] = [hexRgb(bg), hexRgb(bg2), hexRgb(primary), hexRgb(secondary)];
  const blobs = [{ x: w * 0.82, y: h * 0.18, r: Math.max(w, h) * 0.45, c: p, k: 0.22 }, { x: w * 0.12, y: h * 0.9, r: Math.max(w, h) * 0.4, c: s, k: 0.28 }];
  for (let py = 0; py < h; py++) {
    const t = py / Math.max(1, h - 1);
    for (let px = 0; px < w; px++) {
      let c = [0, 1, 2].map((k) => a[k]! + (b[k]! - a[k]!) * t);
      for (const bl of blobs) {
        const f = bl.k * Math.max(0, 1 - Math.hypot(px - bl.x, py - bl.y) / bl.r) ** 2;
        c = c.map((v, k) => v + (bl.c[k]! - v) * f);
      }
      const o = (py * w + px) * 4;
      img.rgba[o] = Math.round(c[0]!); img.rgba[o + 1] = Math.round(c[1]!); img.rgba[o + 2] = Math.round(c[2]!); img.rgba[o + 3] = 255;
    }
  }
  return img;
}

const ICON_SHAPES: Record<string, (s: number) => [number, number][][]> = {
  // shapes in a unit square (0..1), filled non-zero, then scaled to the slot
  check: () => [[[0.24, 0.52], [0.33, 0.43], [0.44, 0.55], [0.68, 0.3], [0.77, 0.39], [0.44, 0.72]]],
  star: () => [Array.from({ length: 10 }, (_, i) => { const ang = -Math.PI / 2 + (i * Math.PI) / 5, r = i % 2 ? 0.14 : 0.32; return [0.5 + r * Math.cos(ang), 0.52 + r * Math.sin(ang)] as [number, number]; })],
  bolt: () => [[[0.56, 0.18], [0.3, 0.56], [0.48, 0.56], [0.42, 0.82], [0.7, 0.42], [0.52, 0.42], [0.6, 0.18]]],
  dot: () => [Array.from({ length: 24 }, (_, i) => [0.5 + 0.13 * Math.cos((i * Math.PI) / 12), 0.5 + 0.13 * Math.sin((i * Math.PI) / 12)] as [number, number])],
  plus: () => [[[0.44, 0.24], [0.56, 0.24], [0.56, 0.44], [0.76, 0.44], [0.76, 0.56], [0.56, 0.56], [0.56, 0.76], [0.44, 0.76], [0.44, 0.56], [0.24, 0.56], [0.24, 0.44], [0.44, 0.44]]],
};

/**
 * An icon slot: a filled circle in `bg` with the glyph in `fg`, `size` px square. The 5 original glyphs are filled
 * shapes; every other icon (and all of them with style "line") is a stroked line icon (motionIcons.ts, Lucide).
 */
export function iconSlot(kind: string, size: number, bg: Rgb, fg: Rgb, style?: "fill" | "line"): Rgba {
  const img = blank(size, size);
  const line = hasLineIcon(kind) && (style === "line" || !ICON_SHAPES[kind]) ? lineIconCoverage(kind, size, Math.round(size * 0.24), 2.25) : null;
  const glyph = line ?? fillPolygons((ICON_SHAPES[kind] ?? ICON_SHAPES.dot!)(size).map((p) => p.map(([x, y]) => [x * size, y * size] as [number, number])), size, size);
  const r = size / 2;
  for (let py = 0; py < size; py++) for (let px = 0; px < size; px++) {
    const circle = Math.min(1, Math.max(0, r - Math.hypot(px + 0.5 - r, py + 0.5 - r)));
    const g = Math.min(1, glyph[py * size + px]!);
    const o = (py * size + px) * 4;
    for (let k = 0; k < 3; k++) img.rgba[o + k] = Math.round(bg[k]! * (1 - g) + fg[k]! * g);
    img.rgba[o + 3] = Math.round(circle * 255);
  }
  return img;
}

/** The width of a line at `px` (advances only, same as rasterizeLine), in pixels. */
export function measureLine(text: string, fonts: Font[], px: number): number {
  const em = fonts[0]!;
  let units = 0;
  for (const ch of text) {
    const cp = ch.codePointAt(0)!;
    let found = false;
    for (const f of fonts) { const g = f.glyphIndex(cp); if (g) { units += (f.advance(g) * em.unitsPerEm) / f.unitsPerEm; found = true; break; } }
    if (!found) units += em.advance(em.glyphIndex(0x20));
  }
  return (units * px) / em.unitsPerEm;
}

/** The largest size <= `px` at which every line fits `maxW`. */
export function fitSize(lines: string[], fonts: Font[], px: number, maxW: number): number {
  const widest = Math.max(1, ...lines.map((l) => measureLine(l, fonts, px)));
  return Math.max(8, Math.floor(Math.min(px, (px * maxW) / widest)));
}

export interface WordImage { img: Rgba; x: number; y: number; line: number; index: number }
/**
 * Lines of text laid out word by word (each word its own raster, so ffmpeg can animate each one): centred on `cx` (or
 * left-aligned at `x0`), the block's vertical centre at `cy`. Positions are frame pixels.
 */
export function layoutWords(lines: string[], fonts: Font[], px: number, colours: Rgb[], opts: { cx?: number; x0?: number; cy: number; lineGap: number }): WordImage[] {
  const space = measureLine(" ", fonts, px);
  const out: WordImage[] = [];
  let index = 0;
  const rows = lines.length;
  lines.forEach((line, li) => {
    const words = line.trim().split(/\s+/).filter(Boolean);
    const widths = words.map((w) => measureLine(w, fonts, px));
    const total = widths.reduce((a, b) => a + b, 0) + space * Math.max(0, words.length - 1);
    let pen = opts.x0 ?? (opts.cx ?? 0) - total / 2;
    words.forEach((w, wi) => {
      const img = rasterizeLine(w, fonts, px, 1e6, colours[li] ?? colours[0]!);
      if (img) {
        const y = opts.cy + (li - (rows - 1) / 2) * opts.lineGap - img.height / 2;
        out.push({ img, x: Math.round(pen - 2), y: Math.round(y), line: li, index: index++ });
      }
      pen += widths[wi]! + space;
    });
  });
  return out;
}

// ---- gap #13: depth layers ----

/** A deterministic pseudo-random sequence (so a scene renders the same every time). */
const seq = (seed: number) => () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };

/** Soft disc at (cx, cy) radius r onto `img`: colour c, peak alpha `a`, `soft` = the share of r that feathers; `ring` > 0 = only an outer band that wide. */
function disc(img: Rgba, cx: number, cy: number, r: number, c: Rgb, a: number, soft: number, ring = 0): void {
  const x0 = Math.max(0, Math.floor(cx - r - 1)), x1 = Math.min(img.width - 1, Math.ceil(cx + r + 1));
  const y0 = Math.max(0, Math.floor(cy - r - 1)), y1 = Math.min(img.height - 1, Math.ceil(cy + r + 1));
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
    const d = Math.hypot(x + 0.5 - cx, y + 0.5 - cy);
    let k = 1 - smooth(r * (1 - soft), r, d);
    if (ring) k *= smooth(r - ring * 2, r - ring, d);
    if (k <= 0) continue;
    const o = (y * img.width + x) * 4, sa = a * k, da = img.rgba[o + 3]! / 255, out = sa + da * (1 - sa);
    for (let ch = 0; ch < 3; ch++) img.rgba[o + ch] = Math.round((c[ch]! * sa + img.rgba[o + ch]! * da * (1 - sa)) / out);
    img.rgba[o + 3] = Math.round(out * 255);
  }
}

/**
 * The mid depth layer (`w` x `h`, transparent): soft discs and thin rings in the primary / secondary colours and
 * white, kept to bands along the frame's edges so the content in the middle stays clean. Pure, deterministic.
 */
export function depthShapes(w: number, h: number, primary: string, secondary: string, seed = 7): Rgba {
  const img = blank(w, h);
  const rnd = seq(seed);
  const cols = [hexRgb(primary), hexRgb(secondary), [255, 255, 255] as Rgb];
  const m = Math.min(w, h);
  for (let i = 0; i < 9; i++) {
    const side = i % 4;
    const along = rnd(), across = 0.04 + rnd() * 0.18;
    const cx = side < 2 ? w * along : side === 2 ? w * across : w * (1 - across);
    const cy = side < 2 ? (side === 0 ? h * across : h * (1 - across)) : h * along;
    const r = m * (0.03 + rnd() * 0.07);
    const c = cols[i % 3]!;
    if (i % 3 === 2) disc(img, cx, cy, r * 1.4, c, 0.55, 0.12, Math.max(1.5, m * 0.004));
    else disc(img, cx, cy, r, c, 0.18 + rnd() * 0.14, 0.5);
  }
  return img;
}

/** The fore depth layer (`w` x `h`, transparent): 3 large, very soft out-of-focus discs near the frame's corners. */
export function foreBokeh(w: number, h: number, colour: string, seed = 11): Rgba {
  const img = blank(w, h);
  const rnd = seq(seed);
  const m = Math.max(w, h);
  const spots: [number, number][] = [[0.04, 0.1], [0.96, 0.86], [0.9, 0.06]];
  for (const [fx, fy] of spots) disc(img, w * fx + (rnd() - 0.5) * w * 0.04, h * fy + (rnd() - 0.5) * h * 0.04, m * (0.06 + rnd() * 0.05), hexRgb(colour), 0.16, 0.9);
  return img;
}
