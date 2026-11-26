/**
 * Glass v2 (Shayan 2026-11-26, his 6 liquid-glass references): the still layers of liquid glass and the glass UI kit
 * as RGBA rasters in plain TypeScript (no image library, no new dependency, no AI model). ffmpeg does the per-frame
 * part (motion.ts): it cuts what is behind each panel at the panel's moving position, bends it with `displace` using
 * the maps made here, frosts and lifts it, masks it to the panel and lays these rasters over it. Pure.
 *
 * - liquidMaps: x / y displacement maps (RGBA, 128 = still) from the panel's rounded-rect SDF: a thick lens, the
 *   bending strongest at the rim and gone past the bezel; red bends a little more and blue a little less (fringes).
 * - liquidBody: the panel's body over the bent footage: tint, inner glow, the top-left specular rim, the darker
 *   bottom-right edge, a thin inner stroke, fine grain. liquidShadow: the soft drop shadow under it.
 * - the UI components (toggle, badge, button, search, chat, stat with bars, widget, app icon, panel, corner label).
 */
import { badgeColours, glassInk, glassItemSize, glassUiLayout, hexRgb, liquidGlassLook, uiUnit, type GlassUiItem, type GlassUiPlaced, type LiquidGlassLook, type MotionPalette } from "@frameloop/shared";
import { lineIconCoverage } from "./motionIcons";
import { blank, blit, iconSlot, measureLine, roundedRectSdf, type Rgba } from "./motionRaster";
import { rasterizeLine, type Font } from "./textRaster";

type Rgb = readonly [number, number, number];
const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
const smooth = (e0: number, e1: number, v: number) => { const t = clamp01((v - e0) / (e1 - e0)); return t * t * (3 - 2 * t); };

/** The lens profile: 1 at the rim (d = 0, distance inside the panel), falling to 0 at the bezel's inner edge. Pure. */
export const lensProfile = (d: number, bezel: number): number => (d <= 0 ? 1 : d >= bezel ? 0 : (1 - d / bezel) ** 2);

/** The outward unit normal of a rounded rect's SDF at (px, py) (central differences). */
export function sdfNormal(px: number, py: number, w: number, h: number, r: number): [number, number] {
  const e = 0.75;
  const gx = roundedRectSdf(px + e, py, 0, 0, w, h, r) - roundedRectSdf(px - e, py, 0, 0, w, h, r);
  const gy = roundedRectSdf(px, py + e, 0, 0, w, h, r) - roundedRectSdf(px, py - e, 0, 0, w, h, r);
  const n = Math.hypot(gx, gy) || 1;
  return [gx / n, gy / n];
}

/**
 * The displacement maps of a `w` x `h` liquid panel (ffmpeg displace: out(p) = in(p + map - 128), per channel). Each
 * pixel inside samples from further in along the inward normal by strength * lensProfile (a convex lens: what is
 * behind the rim is pulled in and bent); R bends (1 + chroma)x, B (1 - chroma)x (fringes); alpha and outside: 128.
 */
export function liquidMaps(w: number, h: number, radius: number, look: Pick<LiquidGlassLook, "bezel" | "strength" | "chroma">): { x: Rgba; y: Rgba } {
  const x = blank(w, h), y = blank(w, h);
  x.rgba.fill(128); y.rgba.fill(128);
  const k = [1 + look.chroma, 1, 1 - look.chroma];
  const q = (v: number) => Math.max(1, Math.min(255, 128 + Math.round(v)));
  for (let py = 0; py < h; py++) for (let px = 0; px < w; px++) {
    const d = -roundedRectSdf(px + 0.5, py + 0.5, 0, 0, w, h, radius);
    if (d < 0) continue;
    const amt = look.strength * lensProfile(d, look.bezel);
    if (amt < 0.5) continue;
    const [nx, ny] = sdfNormal(px + 0.5, py + 0.5, w, h, radius);
    const o = (py * w + px) * 4;
    for (let c = 0; c < 3; c++) { x.rgba[o + c] = q(-nx * amt * k[c]!); y.rgba[o + c] = q(-ny * amt * k[c]!); }
  }
  return { x, y };
}

/** Straight-alpha "over" of one colour at alpha `a` onto pixel offset `o`. */
function over(img: Rgba, o: number, c: Rgb, a: number): void {
  if (a <= 0) return;
  a = Math.min(1, a);
  const b = img.rgba[o + 3]! / 255, out = a + b * (1 - a);
  for (let k = 0; k < 3; k++) img.rgba[o + k] = Math.round((c[k]! * a + img.rgba[o + k]! * b * (1 - a)) / out);
  img.rgba[o + 3] = Math.round(out * 255);
}

/** The light comes from the top-left (unit vector, y down). */
export const GLASS_LIGHT: [number, number] = [-0.6, -0.8];

/**
 * The liquid panel's body (`w` x `h`, transparent outside the rounded rect), laid over the bent, frosted footage:
 * the tint (alpha top -> bottom), an inner glow along the rim, the specular rim on the edges facing the light
 * (top-left, with a soft bloom) and a faint one opposite, the darker edge facing away (bottom-right), a thin inner
 * stroke and fine deterministic grain.
 */
export function liquidBody(w: number, h: number, radius: number, look: LiquidGlassLook, seed = 5): Rgba {
  const img = blank(w, h);
  const fill = hexRgb(look.fill);
  const white: Rgb = [255, 255, 255], shade: Rgb = [8, 10, 22];
  let s = seed >>> 0;
  const rnd = () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
  for (let py = 0; py < h; py++) for (let px = 0; px < w; px++) {
    const sdf = roundedRectSdf(px + 0.5, py + 0.5, 0, 0, w, h, radius);
    const cover = clamp01(0.5 - sdf);
    const g = rnd();
    if (cover <= 0) continue;
    const d = Math.max(0, -sdf);
    const [nx, ny] = sdfNormal(px + 0.5, py + 0.5, w, h, radius);
    const facing = Math.max(0, nx * GLASS_LIGHT[0] + ny * GLASS_LIGHT[1]), away = Math.max(0, -(nx * GLASS_LIGHT[0] + ny * GLASS_LIGHT[1]));
    const o = (py * w + px) * 4;
    over(img, o, fill, look.fillTop + (look.fillBottom - look.fillTop) * (py / Math.max(1, h - 1)));
    over(img, o, white, look.glow * (1 - smooth(0, look.glowW, d)));
    over(img, o, shade, look.darkEdge * away ** 1.2 * (1 - smooth(0, look.rimW * 2.4, d)));
    over(img, o, white, look.highlight * 0.35 * facing ** 2 * (1 - smooth(0, look.rimW * 3.5, d)));
    over(img, o, white, look.highlight * facing ** 2 * (1 - smooth(look.rimW * 0.35, look.rimW, d)));
    over(img, o, white, look.highlight * 0.28 * away ** 3 * (1 - smooth(0, look.rimW * 0.5, d)));
    over(img, o, white, look.stroke * clamp01(1 - Math.abs(d - 1.4) / 0.9));
    over(img, o, white, look.grain * g);
    img.rgba[o + 3] = Math.round(img.rgba[o + 3]! * cover);
  }
  return img;
}

/** The soft drop shadow of a `w` x `h` panel placed at (margin, margin) on a (w + 2m) x (h + 2m) canvas (none under the panel). */
export function liquidShadow(w: number, h: number, radius: number, margin: number, look: Pick<LiquidGlassLook, "shadow" | "shadowBlur" | "shadowOff">): Rgba {
  const img = blank(w + margin * 2, h + margin * 2);
  const b = look.shadowBlur;
  for (let py = 0; py < img.height; py++) for (let px = 0; px < img.width; px++) {
    const cover = clamp01(0.5 - roundedRectSdf(px + 0.5, py + 0.5, margin, margin, w, h, radius));
    const ds = roundedRectSdf(px + 0.5, py + 0.5 - look.shadowOff, margin, margin, w, h, radius);
    const a = look.shadow * (1 - smooth(-b, b, ds)) * (1 - cover);
    if (a <= 0) continue;
    const o = (py * img.width + px) * 4;
    img.rgba[o] = 10; img.rgba[o + 1] = 12; img.rgba[o + 2] = 24; img.rgba[o + 3] = Math.round(a * 255);
  }
  return img;
}

/** The margin a liquid panel's canvas needs around it for its shadow (and a badge hanging over its corner). */
export const liquidMargin = (look: Pick<LiquidGlassLook, "shadowBlur" | "shadowOff">, extra = 0) => Math.ceil(Math.max(look.shadowBlur * 2 + look.shadowOff, extra));

/** A filled, anti-aliased rounded rect onto `img` (over), colour `c` at alpha `a`. */
export function fillRounded(img: Rgba, x: number, y: number, w: number, h: number, r: number, c: Rgb, a = 1): void {
  const x0 = Math.max(0, Math.floor(x) - 1), x1 = Math.min(img.width - 1, Math.ceil(x + w) + 1);
  const y0 = Math.max(0, Math.floor(y) - 1), y1 = Math.min(img.height - 1, Math.ceil(y + h) + 1);
  for (let py = y0; py <= y1; py++) for (let px = x0; px <= x1; px++) {
    const k = clamp01(0.5 - roundedRectSdf(px + 0.5, py + 0.5, x, y, w, h, r));
    if (k > 0) over(img, (py * img.width + px) * 4, c, a * k);
  }
}

/** A soft shadow under a rounded rect (for a knob or a badge). */
function softShadow(img: Rgba, x: number, y: number, w: number, h: number, r: number, blur: number, a: number): void {
  const x0 = Math.max(0, Math.floor(x - blur * 2)), x1 = Math.min(img.width - 1, Math.ceil(x + w + blur * 2));
  const y0 = Math.max(0, Math.floor(y - blur * 2)), y1 = Math.min(img.height - 1, Math.ceil(y + h + blur * 2));
  for (let py = y0; py <= y1; py++) for (let px = x0; px <= x1; px++) {
    const k = a * (1 - smooth(-blur, blur, roundedRectSdf(px + 0.5, py + 0.5, x, y, w, h, r)));
    if (k > 0) over(img, (py * img.width + px) * 4, [10, 12, 24], k);
  }
}

/** A line icon as RGBA in colour `c`, `size` px square. */
export function lineIcon(name: string, size: number, c: Rgb, stroke = 2): Rgba | null {
  const cov = lineIconCoverage(name, Math.max(4, Math.round(size)), 0, stroke);
  if (!cov) return null;
  const s = Math.max(4, Math.round(size));
  const img = blank(s, s);
  for (let i = 0; i < cov.length; i++) { const a = clamp01(cov[i]!); if (!a) continue; img.rgba[i * 4] = c[0]; img.rgba[i * 4 + 1] = c[1]; img.rgba[i * 4 + 2] = c[2]; img.rgba[i * 4 + 3] = Math.round(a * 255); }
  return img;
}

/** Area-average resize of an RGBA raster (premultiplied while averaging): a decoded logo to its slot. */
export function resizeRgba(src: Rgba, w: number, h: number): Rgba {
  const out = blank(w, h);
  const sx = src.width / w, sy = src.height / h;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const ax = Math.floor(x * sx), bx = Math.max(ax + 1, Math.floor((x + 1) * sx)), ay = Math.floor(y * sy), by = Math.max(ay + 1, Math.floor((y + 1) * sy));
    let r = 0, g = 0, b = 0, a = 0, n = 0;
    for (let yy = ay; yy < Math.min(by, src.height); yy++) for (let xx = ax; xx < Math.min(bx, src.width); xx++) {
      const o = (yy * src.width + xx) * 4, al = src.rgba[o + 3]! / 255;
      r += src.rgba[o]! * al; g += src.rgba[o + 1]! * al; b += src.rgba[o + 2]! * al; a += al; n++;
    }
    const o = (y * w + x) * 4;
    if (a > 0) { out.rgba[o] = Math.round(r / a); out.rgba[o + 1] = Math.round(g / a); out.rgba[o + 2] = Math.round(b / a); }
    out.rgba[o + 3] = Math.round((a / Math.max(1, n)) * 255);
  }
  return out;
}

/** Words wrapped greedily to `maxW` at `px` (at most `maxLines`; the rest joins the last line, which then shrinks to fit). */
export function wrapWords(text: string, fonts: Font[], px: number, maxW: number, maxLines: number): string[] {
  const words = text.trim().split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let cur = "";
  for (const w of words) {
    const next = cur ? `${cur} ${w}` : w;
    if (cur && measureLine(next, fonts, px) > maxW && lines.length < maxLines - 1) { lines.push(cur); cur = w; } else cur = next;
  }
  if (cur) lines.push(cur);
  return lines;
}

/** One text line fitted to `maxW` (the size shrinks when it would not fit), or null. */
const textLine = (t: string, fonts: Font[], px: number, maxW: number, c: Rgb) => rasterizeLine(t, fonts, Math.max(6, Math.round(px)), maxW / 0.9, c);

/** An iOS-style switch, `w` x `h`: the track in the accent colour when on (else a faint ink track), the white knob at the end. */
export function toggleSwitch(w: number, h: number, on: boolean, accent: Rgb, ink: Rgb): Rgba {
  const pad = Math.ceil(h * 0.3);
  const img = blank(w + pad * 2, h + pad * 2);
  fillRounded(img, pad, pad, w, h, h / 2, on ? accent : ink, on ? 1 : 0.22);
  const kr = h / 2 - Math.max(1.5, h * 0.07);
  const kx = on ? pad + w - h / 2 - kr : pad + h / 2 - kr, ky = pad + h / 2 - kr;
  softShadow(img, kx, ky + h * 0.05, kr * 2, kr * 2, kr, Math.max(1.5, h * 0.08), 0.28);
  fillRounded(img, kx, ky, kr * 2, kr * 2, kr, [255, 255, 255], 1);
  return img;
}

/** A count badge: a pill in its colour with the number centred (contrast-checked colour), `h` px tall, with a soft shadow. */
export function badgePill(count: number, h: number, fill: string, text: string, fonts: Font[] | null): { img: Rgba; pad: number; w: number; h: number; words: number } {
  const label = String(count);
  const w = Math.max(h, Math.round(h * (0.65 + 0.42 * label.length)));
  const pad = Math.ceil(h * 0.25);
  const img = blank(w + pad * 2, h + pad * 2);
  softShadow(img, pad, pad + h * 0.06, w, h, h / 2, Math.max(1.5, h * 0.1), 0.3);
  fillRounded(img, pad, pad, w, h, h / 2, hexRgb(fill), 1);
  let words = 0;
  if (fonts) {
    const t = textLine(label, fonts, h * 0.62, w - h * 0.3, hexRgb(text));
    if (t) { blit(img, t, Math.round(pad + (w - t.width) / 2), Math.round(pad + (h - t.height) / 2)); words = 1; }
  }
  return { img, pad, w, h, words };
}

/** Colours a glass UI scene draws with: the ink on glass (contrast-checked for the tone), its muted alpha, the accent. */
export interface GlassUiColours { ink: Rgb; mutedAlpha: number; accent: Rgb; onAccent: Rgb; inkRatio: number }
export function glassUiColours(tone: "light" | "dark", pal: MotionPalette, kit?: Parameters<typeof glassInk>[1]): GlassUiColours {
  const ink = glassInk(tone, kit);
  return { ink: hexRgb(ink.hex), mutedAlpha: 0.66, accent: hexRgb(pal.primary), onAccent: hexRgb(pal.onPrimary), inkRatio: Math.round(ink.ratio * 100) / 100 };
}

/** What sits on one item's glass (panel coordinates), and a badge hanging over its top-right corner (centre, panel coordinates). */
export interface ItemContent { layers: { img: Rgba; x: number; y: number; opacity?: number }[]; badge?: { img: Rgba; cx: number; cy: number }; words: number }

/** The px size of an app icon's glyph in a `size` tile. */
export const appIconGlyph = (size: number) => Math.round(size * 0.56);

/**
 * The content of one glass UI item drawn on its `w` x `h` panel: text in the glass ink (contrast-checked), muted text
 * at 66 %, accent parts in the brand's primary. `u` = px per UI unit for this item (its scale and the layout's fit).
 */
export function itemContent(item: GlassUiItem, w: number, h: number, u: number, col: GlassUiColours, fonts: Font[] | null, kit?: Parameters<typeof badgeColours>[1], logo?: Rgba | null): ItemContent {
  const layers: ItemContent["layers"] = [];
  let words = 0;
  const text = (t: string, px: number, maxW: number, x: number, y: number | { cy: number }, opts: { c?: Rgb; muted?: boolean; right?: boolean; centre?: boolean } = {}) => {
    if (!fonts) return null;
    const img = textLine(t, fonts, px, maxW, opts.c ?? col.ink);
    if (!img) return null;
    const ty = typeof y === "number" ? y : y.cy - img.height / 2;
    const tx = opts.centre ? x - img.width / 2 : opts.right ? x - img.width : x - 2;
    layers.push({ img, x: Math.round(tx), y: Math.round(ty), ...(opts.muted ? { opacity: col.mutedAlpha } : {}) });
    words++;
    return img;
  };
  const icon = (name: string, size: number, x: number, cy: number, c: Rgb, opacity?: number) => {
    const img = lineIcon(name, size, c, 2.25);
    if (img) layers.push({ img, x: Math.round(x), y: Math.round(cy - img.height / 2), ...(opacity !== undefined ? { opacity } : {}) });
  };
  const badgeOf = (count: number, colour: Parameters<typeof badgeColours>[0], cx: number, cy: number): ItemContent["badge"] => {
    const bc = badgeColours(colour, kit);
    const b = badgePill(count, Math.round(u * 0.62), bc.fill, bc.text, fonts);
    words += b.words;
    return { img: b.img, cx, cy };
  };
  const pad = u * 0.42;
  switch (item.type) {
    case "panel": {
      let y = pad;
      if (item.title) { const t = text(item.title, u * 0.5, w - pad * 2, pad, y); if (t) y += t.height + u * 0.1; }
      if (item.text && fonts) {
        const px = u * 0.34;
        for (const line of wrapWords(item.text, fonts, px, w - pad * 2, 3)) { const t = text(line, px, w - pad * 2, pad, y, { muted: !!item.title }); if (t) y += t.height * 0.95; }
      }
      return { layers, words };
    }
    case "toggle": {
      const th = u * 0.56, tw = th * 1.68, cx = pad * 0.8;
      let x = cx;
      if (item.icon) {
        const s = Math.round(u * 0.66);
        layers.push({ img: iconSlot(item.icon, s, col.accent, col.onAccent, "line"), x: Math.round(x), y: Math.round(h / 2 - s / 2) });
        x += s + u * 0.22;
      }
      const sw = toggleSwitch(Math.round(tw), Math.round(th), item.on, col.accent, col.ink);
      const swPad = (sw.width - Math.round(tw)) / 2;
      layers.push({ img: sw, x: Math.round(w - pad * 0.9 - tw - swPad), y: Math.round(h / 2 - sw.height / 2) });
      text(item.label, u * 0.38, w - x - tw - pad * 1.6, x, { cy: h / 2 });
      return { layers, words };
    }
    case "badge": { const badge = badgeOf(item.count, item.colour, w / 2, h / 2); return { layers, words, badge }; }
    case "button": {
      const c = item.filled ? col.onAccent : col.ink;
      if (item.filled) { const b = blank(w, h); fillRounded(b, 0, 0, w, h, h / 2, col.accent, 0.92); layers.push({ img: b, x: 0, y: 0 }); }
      const isz = u * 0.46;
      const tw = fonts ? Math.min(measureLine(item.label, fonts, u * 0.38), w - pad * 2 - (item.icon ? isz * 1.3 : 0)) : 0;
      let x = (w - tw - (item.icon ? isz * 1.3 : 0)) / 2;
      if (item.icon) { icon(item.icon, isz, x, h / 2, c); x += isz * 1.3; }
      text(item.label, u * 0.38, w - pad * 2, x, { cy: h / 2 }, { c });
      return { layers, words };
    }
    case "search": {
      const isz = u * 0.46;
      icon("search", isz, pad * 0.9, h / 2, col.ink, col.mutedAlpha);
      text(item.placeholder, u * 0.38, w - pad * 2 - isz * 1.4, pad * 0.9 + isz * 1.35, { cy: h / 2 }, { muted: true });
      return { layers, words };
    }
    case "chat": {
      const s = Math.round(u * 0.8);
      layers.push({ img: iconSlot("user", s, col.accent, col.onAccent, "line"), x: Math.round(pad * 0.8), y: Math.round(h / 2 - s / 2) });
      const x = pad * 0.8 + s + u * 0.24, maxW = w - x - pad;
      if (fonts) {
        const px = u * 0.36;
        const lines = wrapWords(item.text, fonts, px, maxW, 2);
        const lh = px * 1.25;
        lines.forEach((line, i) => text(line, px, maxW, x, { cy: h / 2 + (i - (lines.length - 1) / 2) * lh }));
      }
      const badge = item.badge !== undefined ? badgeOf(item.badge, item.badgeColour, w - u * 0.12, u * 0.12) : undefined;
      return { layers, words, ...(badge ? { badge } : {}) };
    }
    case "stat": {
      let y = pad * 0.9;
      const t = text(item.title, u * 0.3, w - pad * 2, pad, y, { muted: true });
      if (t) y += t.height;
      const v = text(item.value, u * 0.66, w - pad * 2, pad, y - u * 0.05);
      if (v) y += v.height;
      const top = Math.max(y + u * 0.12, h * 0.48), bottom = h - pad;
      const n = item.bars.length, slot = (w - pad * 2) / n, bw = Math.max(2, slot * 0.58);
      const max = Math.max(...item.bars, 1e-9);
      const hi = item.highlight ?? n - 1;
      const bars = blank(w, h);
      item.bars.forEach((b, i) => {
        const bh = Math.max(bw, (bottom - top) * Math.max(0.08, b / max));
        fillRounded(bars, pad + i * slot + (slot - bw) / 2, bottom - bh, bw, bh, bw / 2, i === hi ? col.accent : col.ink, i === hi ? 1 : 0.22);
      });
      layers.push({ img: bars, x: 0, y: 0 });
      return { layers, words };
    }
    case "widget": {
      let x = pad;
      const isz = u * 0.5;
      if (item.icon) { icon(item.icon, isz, pad, pad + isz / 2, col.accent); x += isz + u * 0.16; }
      text(item.title, u * 0.32, w - x - pad, x, { cy: pad + isz / 2 }, { muted: true });
      text(item.value, u * 0.74, w - pad * 2, pad, { cy: h * 0.56 });
      if (item.subtitle) text(item.subtitle, u * 0.3, w - pad * 2, pad, { cy: h - pad - u * 0.18 }, { muted: true });
      return { layers, words };
    }
    case "app_icon": {
      const g = appIconGlyph(Math.min(w, h));
      if (item.glyph === "logo" && logo) layers.push({ img: resizeRgba(logo, g, g), x: Math.round((w - g) / 2), y: Math.round((h - g) / 2) });
      else {
        const name = item.glyph === "logo" ? "sparkles" : item.glyph;
        const shadow = lineIcon(name, g, [10, 12, 24], 2.4), glyph = lineIcon(name, g, [255, 255, 255], 2.4);
        if (shadow) layers.push({ img: shadow, x: Math.round((w - g) / 2), y: Math.round((h - g) / 2 + Math.max(1, g * 0.02)), opacity: 0.25 });
        if (glyph) layers.push({ img: glyph, x: Math.round((w - g) / 2), y: Math.round((h - g) / 2) });
      }
      const badge = item.badge !== undefined ? badgeOf(item.badge, item.badgeColour, w - u * 0.18, u * 0.18) : undefined;
      return { layers, words, ...(badge ? { badge } : {}) };
    }
    case "label": {
      if (fonts) {
        const shadow = textLine(item.text, fonts, u * 0.3, w + u, [10, 12, 24]);
        const t = textLine(item.text, fonts, u * 0.3, w + u, [255, 255, 255]);
        if (shadow) layers.push({ img: shadow, x: -2, y: Math.round((h - shadow.height) / 2) + 1, opacity: 0.45 });
        if (t) { layers.push({ img: t, x: -2, y: Math.round((h - t.height) / 2) }); words++; }
      }
      return { layers, words };
    }
  }
}

/** One placed glass UI item, ready for ffmpeg: its canvas (panel + margin), the glass under it and what sits on it. */
export interface GlassItemPlan {
  index: number; type: GlassUiItem["type"]; placed: GlassUiPlaced; margin: number; canvasW: number; canvasH: number;
  /** liquid / blur glass: the shadow, the maps (none: no bending) and the frost of the cut; none = no glass (label, badge).
   * The body (tint, rim light) is the first of `layers`. */
  glass?: { shadow: Rgba; maps?: { x: Rgba; y: Rgba }; sigma: number; brightness: number; saturation: number };
  /** content rasters in canvas coordinates */
  layers: { img: Rgba; x: number; y: number }[];
  words: number;
}

/**
 * Every item of a glass UI scene (layout from shared glassUiLayout), each on a canvas of its panel plus a margin:
 * glass items get the liquid look (thick for app icons) or the blur look (no bending), their body and content; a
 * badge hangs over its item's top-right corner; labels and standalone badges have no glass. Pure.
 */
export function glassUiPlan(items: GlassUiItem[], W: number, H: number, o: { glass: "liquid" | "blur"; tone: "light" | "dark"; frost?: "clear" | "soft" | "frosted"; pal: MotionPalette; kit?: Parameters<typeof glassInk>[1]; fonts: Font[] | null; logo?: Rgba | null }): GlassItemPlan[] {
  const placed = glassUiLayout(W, H, items);
  const col = glassUiColours(o.tone, o.pal, o.kit);
  return items.map((item, i) => {
    const p = placed[i]!;
    const nat = glassItemSize(item, W, H);
    const u = uiUnit(W, H) * (item.scale ?? 1) * (p.rect.w / Math.max(1, nat.w));
    const { w, h } = p.rect;
    const content = itemContent(item, w, h, u, col, o.fonts, o.kit, o.logo);
    const hasGlass = item.type !== "label" && item.type !== "badge";
    const look = liquidGlassLook(W, H, w, h, { thick: item.type === "app_icon", tone: o.tone, ...(o.frost ? { frost: o.frost } : {}) });
    const badgeReach = content.badge ? Math.ceil(Math.max(content.badge.img.width, content.badge.img.height) / 2 + 2) : 0;
    const margin = hasGlass ? liquidMargin(look, badgeReach) : Math.max(4, badgeReach);
    const layers: GlassItemPlan["layers"] = [];
    if (hasGlass) layers.push({ img: liquidBody(w, h, p.radius, look, 5 + i), x: margin, y: margin });
    for (const l of content.layers) {
      if (l.opacity !== undefined && l.opacity < 1) { const c = blank(l.img.width, l.img.height); blit(c, l.img, 0, 0, l.opacity); layers.push({ img: c, x: margin + l.x, y: margin + l.y }); }
      else layers.push({ img: l.img, x: margin + l.x, y: margin + l.y });
    }
    if (content.badge) layers.push({ img: content.badge.img, x: Math.round(margin + content.badge.cx - content.badge.img.width / 2), y: Math.round(margin + content.badge.cy - content.badge.img.height / 2) });
    const plan: GlassItemPlan = { index: i, type: item.type, placed: p, margin, canvasW: w + margin * 2, canvasH: h + margin * 2, layers, words: content.words };
    if (hasGlass) {
      plan.glass = {
        shadow: liquidShadow(w, h, p.radius, margin, look),
        ...(o.glass === "liquid" ? { maps: liquidMaps(w, h, p.radius, look) } : {}),
        sigma: o.glass === "blur" && !o.frost ? Math.max(look.sigma, Math.min(W, H) * 0.028) : look.sigma, brightness: look.brightness, saturation: look.saturation,
      };
    }
    return plan;
  });
}
