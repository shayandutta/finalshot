/**
 * Ads gap #9: the still layers of a motion-graphics scene as RGBA rasters, in plain TypeScript (no image library, no
 * new dependency): the background (gradient + soft colour blobs), the rounded "glass" panel (signed-distance fill,
 * edge, soft shadow), icon slots, masks, and words of text (textRaster.ts with the brand font). ffmpeg animates them
 * (motion.ts). Pure.
 */
import { hexRgb } from "@frameloop/shared";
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
 */
export function glassPanel(w: number, h: number, radius: number, tint: Rgb = [255, 255, 255]): { img: Rgba; margin: number } {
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
    const fillA = 0.66 - 0.1 * ((py - margin) / h);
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

/** An icon slot: a filled circle in `bg` with the glyph in `fg`, `size` px square. */
export function iconSlot(kind: string, size: number, bg: Rgb, fg: Rgb): Rgba {
  const img = blank(size, size);
  const glyph = fillPolygons((ICON_SHAPES[kind] ?? ICON_SHAPES.dot!)(size).map((p) => p.map(([x, y]) => [x * size, y * size] as [number, number])), size, size);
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
