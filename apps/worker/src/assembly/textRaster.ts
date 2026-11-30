import { readFileSync } from "node:fs";
import { inflateSync } from "node:zlib";

/**
 * The end card's line of text in the brand font WITHOUT ffmpeg drawtext and WITHOUT a new dependency (the owner
 * 2026-11-23: this Mac's ffmpeg 8.0.1 has no libfreetype; no new ffmpeg build). Plain TypeScript, node:zlib only:
 * read the fontsource WOFF 1.0 (zlib-compressed sfnt), TrueType outlines (glyf/loca, simple + composite glyphs), cmap
 * (format 4 / 12) and hmtx advances; flatten the quadratic contours and fill them non-zero with 4x4 supersampling into
 * RGBA, which the editor overlays with ffmpeg (same path as the logo). Not done: kerning (GPOS) and ligatures (GSUB):
 * advances only, fine for one short line of a display serif.
 */
type Pt = [number, number];

export interface Font {
  unitsPerEm: number;
  ascender: number;
  descender: number;
  glyphIndex(cp: number): number; // 0 = missing
  advance(g: number): number;
  contours(g: number): Pt[][]; // font units, y up, flattened
}

/** WOFF 1.0 -> its sfnt tables (decompressed). */
export function woffTables(buf: Buffer): Map<string, Buffer> {
  const sig = buf.toString("latin1", 0, 4);
  const tables = new Map<string, Buffer>();
  if (sig === "wOFF") {
    const n = buf.readUInt16BE(12);
    for (let i = 0; i < n; i++) {
      const o = 44 + i * 20;
      const tag = buf.toString("latin1", o, o + 4), off = buf.readUInt32BE(o + 4), comp = buf.readUInt32BE(o + 8), orig = buf.readUInt32BE(o + 12);
      const data = buf.subarray(off, off + comp);
      tables.set(tag, comp < orig ? inflateSync(data) : Buffer.from(data));
    }
    return tables;
  }
  // a plain TrueType file (END_CARD_FONT may point at a .ttf)
  const n = buf.readUInt16BE(4);
  for (let i = 0; i < n; i++) {
    const o = 12 + i * 16;
    tables.set(buf.toString("latin1", o, o + 4), buf.subarray(buf.readUInt32BE(o + 8), buf.readUInt32BE(o + 8) + buf.readUInt32BE(o + 12)));
  }
  return tables;
}

function cmapLookup(cmap: Buffer): (cp: number) => number {
  const n = cmap.readUInt16BE(2);
  let f4: number | undefined, f12: number | undefined;
  for (let i = 0; i < n; i++) {
    const pid = cmap.readUInt16BE(4 + i * 8), eid = cmap.readUInt16BE(6 + i * 8), off = cmap.readUInt32BE(8 + i * 8);
    const fmt = cmap.readUInt16BE(off);
    if (fmt === 12 && (pid === 0 || (pid === 3 && eid === 10))) f12 = off;
    if (fmt === 4 && (pid === 0 || (pid === 3 && eid === 1))) f4 ??= off;
  }
  if (f12 !== undefined) {
    const o = f12, groups = cmap.readUInt32BE(o + 12);
    return (cp) => {
      for (let g = 0; g < groups; g++) {
        const p = o + 16 + g * 12, s = cmap.readUInt32BE(p), e = cmap.readUInt32BE(p + 4);
        if (cp >= s && cp <= e) return cmap.readUInt32BE(p + 8) + cp - s;
      }
      return 0;
    };
  }
  if (f4 === undefined) return () => 0;
  const o = f4, seg = cmap.readUInt16BE(o + 6) / 2;
  const ends = o + 14, starts = ends + seg * 2 + 2, deltas = starts + seg * 2, ranges = deltas + seg * 2;
  return (cp) => {
    if (cp > 0xffff) return 0;
    for (let i = 0; i < seg; i++) {
      if (cp > cmap.readUInt16BE(ends + i * 2)) continue;
      const start = cmap.readUInt16BE(starts + i * 2);
      if (cp < start) return 0;
      const delta = cmap.readInt16BE(deltas + i * 2), ro = cmap.readUInt16BE(ranges + i * 2);
      if (!ro) return (cp + delta) & 0xffff;
      const g = cmap.readUInt16BE(ranges + i * 2 + ro + (cp - start) * 2);
      return g ? (g + delta) & 0xffff : 0;
    }
    return 0;
  };
}

/** Pure: one quadratic TrueType contour (on/off-curve points) -> a flattened polygon. */
export function flattenQuadratic(pts: { x: number; y: number; on: boolean }[], steps = 6): Pt[] {
  if (!pts.length) return [];
  const n = pts.length;
  // start on an on-curve point (or the midpoint of two off-curve ones)
  const s = pts.findIndex((p) => p.on);
  const start = s >= 0 ? pts[s]! : { x: (pts[0]!.x + pts[n - 1]!.x) / 2, y: (pts[0]!.y + pts[n - 1]!.y) / 2, on: true };
  const out: Pt[] = [[start.x, start.y]];
  let cur = start, ctrl: { x: number; y: number } | null = null;
  const quad = (c: { x: number; y: number }, e: { x: number; y: number }) => {
    for (let k = 1; k <= steps; k++) {
      const t = k / steps, u = 1 - t;
      out.push([u * u * cur.x + 2 * u * t * c.x + t * t * e.x, u * u * cur.y + 2 * u * t * c.y + t * t * e.y]);
    }
  };
  // the points after the start, in order, then back to the start (an all-off contour: every point, then the midpoint)
  const seq = s >= 0 && pts[s]!.on ? [...pts.slice(s + 1), ...pts.slice(0, s + 1)] : [...pts, start];
  for (const p of seq) {
    if (p.on) {
      if (ctrl) quad(ctrl, p); else out.push([p.x, p.y]);
      cur = p; ctrl = null;
    } else if (ctrl) {
      const mid = { x: (ctrl.x + p.x) / 2, y: (ctrl.y + p.y) / 2, on: true };
      quad(ctrl, mid); cur = mid; ctrl = p;
    } else ctrl = p;
  }
  return out;
}

export function loadFont(file: string): Font {
  const t = woffTables(readFileSync(file));
  const need = (tag: string) => { const b = t.get(tag); if (!b) throw new Error(`font ${file} has no ${tag} table (TrueType outlines needed)`); return b; };
  const head = need("head"), hhea = need("hhea"), hmtx = need("hmtx"), loca = need("loca"), glyf = need("glyf"), maxp = need("maxp"), cmap = need("cmap");
  const unitsPerEm = head.readUInt16BE(18), longLoca = head.readInt16BE(50) === 1, numGlyphs = maxp.readUInt16BE(4), numH = hhea.readUInt16BE(34);
  const offset = (g: number) => (longLoca ? loca.readUInt32BE(g * 4) : loca.readUInt16BE(g * 2) * 2);
  const lookup = cmapLookup(cmap);
  const rawPoints = (g: number, depth = 0): { x: number; y: number; on: boolean }[][] => {
    if (g < 0 || g >= numGlyphs || depth > 8) return [];
    const o = offset(g), end = offset(g + 1);
    if (end <= o) return [];
    const nc = glyf.readInt16BE(o);
    if (nc >= 0) {
      const ends: number[] = [];
      for (let i = 0; i < nc; i++) ends.push(glyf.readUInt16BE(o + 10 + i * 2));
      const np = nc ? ends[nc - 1]! + 1 : 0;
      let p = o + 10 + nc * 2;
      p += 2 + glyf.readUInt16BE(p);
      const flags: number[] = [];
      while (flags.length < np) {
        const f = glyf[p++]!;
        flags.push(f);
        if (f & 8) { const r = glyf[p++]!; for (let k = 0; k < r; k++) flags.push(f); }
      }
      const xs: number[] = [], ys: number[] = [];
      let v = 0;
      for (const f of flags) { if (f & 2) { const d = glyf[p++]!; v += f & 16 ? d : -d; } else if (!(f & 16)) { v += glyf.readInt16BE(p); p += 2; } xs.push(v); }
      v = 0;
      for (const f of flags) { if (f & 4) { const d = glyf[p++]!; v += f & 32 ? d : -d; } else if (!(f & 32)) { v += glyf.readInt16BE(p); p += 2; } ys.push(v); }
      const out: { x: number; y: number; on: boolean }[][] = [];
      let s = 0;
      for (const e of ends) { out.push(flags.slice(s, e + 1).map((f, i) => ({ x: xs[s + i]!, y: ys[s + i]!, on: !!(f & 1) }))); s = e + 1; }
      return out;
    }
    // composite glyph: components with an offset (and maybe a scale); point-matching args are not supported (rare)
    const out: { x: number; y: number; on: boolean }[][] = [];
    let p = o + 10, more = true;
    while (more) {
      const f = glyf.readUInt16BE(p), cg = glyf.readUInt16BE(p + 2);
      p += 4;
      let dx: number, dy: number;
      if (f & 1) { dx = glyf.readInt16BE(p); dy = glyf.readInt16BE(p + 2); p += 4; } else { dx = glyf.readInt8(p); dy = glyf.readInt8(p + 1); p += 2; }
      if (!(f & 2)) { dx = 0; dy = 0; }
      let a = 1, b = 0, c = 0, d = 1;
      const f2 = (q: number) => glyf.readInt16BE(q) / 16384;
      if (f & 8) { a = d = f2(p); p += 2; } else if (f & 0x40) { a = f2(p); d = f2(p + 2); p += 4; } else if (f & 0x80) { a = f2(p); b = f2(p + 2); c = f2(p + 4); d = f2(p + 6); p += 8; }
      for (const contour of rawPoints(cg, depth + 1)) out.push(contour.map((q) => ({ x: a * q.x + c * q.y + dx, y: b * q.x + d * q.y + dy, on: q.on })));
      more = !!(f & 0x20);
    }
    return out;
  };
  return {
    unitsPerEm, ascender: hhea.readInt16BE(4), descender: hhea.readInt16BE(6),
    glyphIndex: lookup,
    advance: (g) => hmtx.readUInt16BE(Math.min(g, numH - 1) * 4),
    contours: (g) => rawPoints(g).map((c) => flattenQuadratic(c)),
  };
}

/** Pure: polygons (pixel units, y down) -> coverage 0..1 per pixel, non-zero fill, S x S supersampling. */
export function fillPolygons(polys: Pt[][], width: number, height: number, S = 4): Float32Array {
  const W = width * S, H = height * S;
  const edges = polys.flatMap((p) => p.map((a, k) => { const b = p[(k + 1) % p.length]!; return [a[0] * S, a[1] * S, b[0] * S, b[1] * S] as const; }));
  const cov = new Float32Array(width * height);
  const inc = 1 / (S * S);
  for (let row = 0; row < H; row++) {
    const yc = row + 0.5;
    const xs: { x: number; w: number }[] = [];
    for (const [x0, y0, x1, y1] of edges) if ((y0 <= yc && y1 > yc) || (y1 <= yc && y0 > yc)) xs.push({ x: x0 + ((yc - y0) / (y1 - y0)) * (x1 - x0), w: y1 > y0 ? 1 : -1 });
    xs.sort((a, b) => a.x - b.x);
    let wind = 0;
    const py = Math.floor(row / S);
    for (let k = 0; k < xs.length - 1; k++) {
      wind += xs[k]!.w;
      if (wind !== 0) for (let c = Math.max(0, Math.ceil(xs[k]!.x - 0.5)); c < Math.min(W, Math.ceil(xs[k + 1]!.x - 0.5)); c++) cov[py * width + Math.floor(c / S)]! += inc;
    }
  }
  return cov;
}

/**
 * The line of text as RGBA (premultiplied-free, straight alpha), `maxWidth` px wide at most: the font size shrinks
 * until the line fits 90% of it. Height = the font's ascender-descender span. Missing glyphs are tried in the
 * fallback fonts (latin-ext), else skipped. Returns null for an empty line.
 */
export function rasterizeLine(text: string, fonts: Font[], sizePx: number, maxWidth: number, rgb: readonly [number, number, number]): { width: number; height: number; rgba: Buffer } | null {
  const chars = [...text.trim()];
  if (!chars.length || !fonts.length) return null;
  const glyphs = chars.map((ch) => {
    const cp = ch.codePointAt(0)!;
    for (const f of fonts) { const g = f.glyphIndex(cp); if (g) return { f, g }; }
    return { f: fonts[0]!, g: fonts[0]!.glyphIndex(0x20) };
  });
  const em = fonts[0]!;
  const unitsWidth = glyphs.reduce((s, { f, g }) => s + (f.advance(g) * em.unitsPerEm) / f.unitsPerEm, 0);
  const size = Math.max(6, Math.min(sizePx, (maxWidth * 0.9 * em.unitsPerEm) / Math.max(1, unitsWidth)));
  const k = size / em.unitsPerEm;
  const width = Math.max(2, Math.ceil(unitsWidth * k) + 4), height = Math.max(2, Math.ceil((em.ascender - em.descender) * k) + 4);
  const polys: Pt[][] = [];
  let pen = 2;
  for (const { f, g } of glyphs) {
    const s = size / f.unitsPerEm;
    for (const c of f.contours(g)) polys.push(c.map(([x, y]) => [pen + x * s, 2 + em.ascender * k - y * s]));
    pen += f.advance(g) * s;
  }
  const cov = fillPolygons(polys, width, height);
  const rgba = Buffer.alloc(width * height * 4);
  for (let i = 0; i < cov.length; i++) {
    const a = Math.min(1, cov[i]!);
    if (!a) continue;
    rgba[i * 4] = rgb[0]; rgba[i * 4 + 1] = rgb[1]; rgba[i * 4 + 2] = rgb[2]; rgba[i * 4 + 3] = Math.round(a * 255);
  }
  return { width, height, rgba };
}
