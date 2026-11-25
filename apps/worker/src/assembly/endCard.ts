import { existsSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";

/**
 * Part 2 item 9: the end card (one line + the farsight logo, brand colours and font), rendered by ffmpeg in the editor.
 * The logo is the wordmark's own outlines (apps/web/components/brand/Wordmark.tsx, copied by hand: keep in sync),
 * rasterised here in plain TypeScript (no image library), so the card needs only ffmpeg. The line of text is rasterised
 * the same way from the brand font file (textRaster.ts; no drawtext needed, Shayan 2026-11-23); without the font file
 * the card shows the logo only and says why (cardTextSkipped).
 */
export const END_CARD_SEC = 2.5;
/** Brand colours (apps/web/app/globals.css): kohl page black, bone text, saffron-to-rose bindu gradient. */
export const BRAND = { bg: "000000", text: "f2eee6", from: [0xff, 0x99, 0x33], to: [0xff, 0x2e, 0x63] } as const;

const VIEW = { x: 8, y: -1538, w: 8219, h: 2108 };
const PATH = "M719 -1056H503V-1143C503 -1227 534 -1259 619 -1259H719V-1490H552C324 -1490 209 -1390 209 -1193V-1056H18V-825H209V0H503V-825H719ZM1308.9 18C1470.9 18 1561.9 -46 1617.9 -149H1621.9V0H1909.9V-716C1909.9 -942 1743.9 -1078 1454.9 -1078C1164.9 -1078 992.9 -940 979.9 -722H1256.9C1263.9 -803 1335.9 -859 1445.9 -859C1553.9 -859 1618.9 -805 1618.9 -727V-720C1618.9 -652 1550.9 -643 1357.9 -624C1137.9 -604 945.9 -536 945.9 -298C945.9 -87 1097.9 18 1308.9 18ZM1390.9 -187C1291.9 -187 1227.9 -231 1227.9 -306C1227.9 -390 1307.9 -429 1408.9 -444C1503.9 -459 1586.9 -473 1620.9 -492V-386C1620.9 -272 1532.9 -187 1390.9 -187ZM2240.8 0H2535.8V-572C2535.8 -731 2624.8 -815 2745.8 -815C2795.8 -815 2850.8 -811 2872.8 -810V-1061C2848.8 -1062 2819.8 -1063 2785.8 -1063C2646.8 -1063 2566.8 -1003 2527.8 -876H2524.8V-1056H2240.8ZM3566.6 26C3842.6 26 4034.6 -112 4034.6 -323C4034.6 -478 3936.6 -570 3723.6 -612L3523.6 -651C3442.6 -668 3395.6 -703 3395.6 -757C3395.6 -820 3456.6 -869 3557.6 -869C3661.6 -869 3733.6 -806 3735.6 -721H4008.6C4002.6 -941 3822.6 -1078 3549.6 -1078C3274.6 -1078 3101.6 -946 3101.6 -746C3101.6 -582 3210.6 -478 3415.6 -438L3600.6 -402C3686.6 -385 3737.6 -352 3737.6 -296C3737.6 -231 3670.6 -185 3561.6 -185C3446.6 -185 3378.6 -240 3367.6 -332H3077.6C3095.6 -105 3292.6 26 3566.6 26ZM4315.5 0H4610.5V-1056H4315.5ZM5440.4 432C5746.4 432 5956.4 294 5956.4 -41V-1056H5665.4V-903H5664.4C5597.4 -1020 5487.4 -1078 5350.4 -1078C5080.4 -1078 4895.4 -853 4895.4 -536C4895.4 -221 5076.4 1 5352.4 1C5490.4 1 5601.4 -55 5664.4 -179H5665.4V-17C5665.4 135 5584.4 215 5440.4 215C5330.4 215 5252.4 170 5231.4 90H4947.4C4977.4 295 5140.4 432 5440.4 432ZM5428.4 -235C5285.4 -235 5192.4 -346 5192.4 -540C5192.4 -734 5285.4 -844 5428.4 -844C5577.4 -844 5676.4 -724 5676.4 -540C5676.4 -355 5577.4 -235 5428.4 -235ZM6583.3 -587C6583.3 -751 6668.3 -824 6790.3 -824C6913.3 -824 6984.3 -749 6984.3 -607V0H7278.3V-661C7278.3 -928 7133.3 -1078 6908.3 -1078C6759.3 -1078 6654.3 -1013 6583.3 -897V-1490H6288.3V0H6583.3ZM8217.2 -1056H8001.2V-1344H7706.2V-1056H7524.2V-825H7706.2V-280C7706.2 -88 7813.2 0 8045.2 0H8217.2V-231H8104.2C8024.2 -231 8001.2 -254 8001.2 -326V-825H8217.2Z";
const BAR = { x: 18, y: -1088, w: 8199, h: 92 };
const DOT = { cx: 4463, cy: -1368, r: 160 };

/** The wordmark path as closed polygons (cubics flattened), in viewBox units. Only M, L, H, V, C, Z (absolute) occur. */
export function wordmarkPolygons(d = PATH): [number, number][][] {
  const toks = d.match(/[MLHVCZ]|-?\d*\.?\d+/g) ?? [];
  const polys: [number, number][][] = [];
  let cur: [number, number][] = [], x = 0, y = 0, i = 0, cmd = "";
  const num = () => Number(toks[i++]);
  while (i < toks.length) {
    if (/[MLHVCZ]/.test(toks[i]!)) cmd = toks[i++]!;
    if (cmd === "M") { if (cur.length) polys.push(cur); x = num(); y = num(); cur = [[x, y]]; cmd = "L"; }
    else if (cmd === "L") { x = num(); y = num(); cur.push([x, y]); }
    else if (cmd === "H") { x = num(); cur.push([x, y]); }
    else if (cmd === "V") { y = num(); cur.push([x, y]); }
    else if (cmd === "C") {
      const x1 = num(), y1 = num(), x2 = num(), y2 = num(), x3 = num(), y3 = num();
      for (let k = 1; k <= 12; k++) {
        const t = k / 12, u = 1 - t;
        cur.push([u * u * u * x + 3 * u * u * t * x1 + 3 * u * t * t * x2 + t * t * t * x3, u * u * u * y + 3 * u * u * t * y1 + 3 * u * t * t * y2 + t * t * t * y3]);
      }
      x = x3; y = y3;
    } else if (cmd === "Z") { if (cur.length) polys.push(cur); cur = []; }
    else i++;
  }
  if (cur.length) polys.push(cur);
  return polys;
}

/**
 * The logo as RGBA pixels, `width` wide (height from the viewBox): bone letters and bar, the gradient bindu.
 * Non-zero fill, 4x4 supersampling. Pure.
 */
export function rasterizeWordmark(width: number): { width: number; height: number; rgba: Buffer } {
  const height = Math.max(1, Math.round((width * VIEW.h) / VIEW.w));
  const S = 4, W = width * S, H = height * S, scale = W / VIEW.w;
  const cover = new Uint8Array(W * H); // 1 = inside the letters or the bar
  const edges = wordmarkPolygons().flatMap((p) => p.map((a, k) => { const b = p[(k + 1) % p.length]!; return [(a[0] - VIEW.x) * scale, (a[1] - VIEW.y) * scale, (b[0] - VIEW.x) * scale, (b[1] - VIEW.y) * scale] as const; }));
  for (let row = 0; row < H; row++) {
    const yc = row + 0.5;
    const xs: { x: number; w: number }[] = [];
    for (const [x0, y0, x1, y1] of edges) {
      if ((y0 <= yc && y1 > yc) || (y1 <= yc && y0 > yc)) xs.push({ x: x0 + ((yc - y0) / (y1 - y0)) * (x1 - x0), w: y1 > y0 ? 1 : -1 });
    }
    xs.sort((a, b) => a.x - b.x);
    let wind = 0;
    for (let k = 0; k < xs.length - 1; k++) {
      wind += xs[k]!.w;
      if (wind !== 0) for (let c = Math.max(0, Math.ceil(xs[k]!.x - 0.5)); c < Math.min(W, Math.ceil(xs[k + 1]!.x - 0.5)); c++) cover[row * W + c] = 1;
    }
  }
  const bar = { x0: (BAR.x - VIEW.x) * scale, y0: (BAR.y - VIEW.y) * scale, x1: (BAR.x + BAR.w - VIEW.x) * scale, y1: (BAR.y + BAR.h - VIEW.y) * scale };
  for (let row = Math.floor(bar.y0); row < Math.min(H, Math.ceil(bar.y1)); row++) for (let c = Math.max(0, Math.floor(bar.x0)); c < Math.min(W, Math.ceil(bar.x1)); c++) cover[row * W + c] = 1;
  const dot = { cx: (DOT.cx - VIEW.x) * scale, cy: (DOT.cy - VIEW.y) * scale, r: DOT.r * scale };
  const rgba = Buffer.alloc(width * height * 4);
  const bone = [0xf2, 0xee, 0xe6];
  for (let py = 0; py < height; py++) for (let px = 0; px < width; px++) {
    let ink = 0, bindu = 0;
    for (let sy = 0; sy < S; sy++) for (let sx = 0; sx < S; sx++) {
      const X = px * S + sx, Y = py * S + sy;
      if (Math.hypot(X + 0.5 - dot.cx, Y + 0.5 - dot.cy) <= dot.r) bindu++;
      else if (cover[Y * W + X]) ink++;
    }
    const n = S * S, o = (py * width + px) * 4;
    const t = Math.min(1, Math.max(0, (px - (dot.cx - dot.r) / S + py - (dot.cy - dot.r) / S) / ((4 * dot.r) / S)));
    const grad = BRAND.from.map((f, k) => Math.round(f + (BRAND.to[k]! - f) * t));
    const a = (ink + bindu) / n;
    for (let k = 0; k < 3; k++) rgba[o + k] = a ? Math.round((bone[k]! * ink + grad[k]! * bindu) / (ink + bindu)) : 0;
    rgba[o + 3] = Math.round(a * 255);
  }
  return { width, height, rgba };
}

/** The brand font for the card's line (Instrument Serif, OFL-1.1): END_CARD_FONT, else the web app's fontsource copy. */
export function brandFontFile(env: NodeJS.ProcessEnv = process.env, from = process.cwd()): string | undefined {
  if (env.END_CARD_FONT && existsSync(env.END_CARD_FONT)) return env.END_CARD_FONT;
  return fontsourceFile("instrument-serif", "instrument-serif-latin-400-normal.woff", from);
}

/**
 * A static fontsource WOFF 1.0 file (`@fontsource/<pkg>/files/<file>`): the package's own node_modules link (the worker's
 * dependency), else the pnpm store (`node_modules/.pnpm/@fontsource+<pkg>@x`), from `from` and up to two levels above.
 */
export function fontsourceFile(pkg: string, file: string, from = process.cwd()): string | undefined {
  for (const up of [".", "..", "../.."]) {
    const own = resolve(from, up, "node_modules/@fontsource", pkg, "files", file);
    if (existsSync(own)) return own;
    const pnpm = resolve(from, up, "node_modules/.pnpm");
    if (!existsSync(pnpm)) continue;
    const dir = readdirSync(pnpm).find((n) => n.startsWith(`@fontsource+${pkg}@`));
    const f = dir && join(pnpm, dir, "node_modules/@fontsource", pkg, "files", file);
    if (f && existsSync(f)) return f;
  }
  return undefined;
}

/** drawtext text escaping (ffmpeg filter syntax): backslash, colon, quote, percent. */
export const drawtextEscape = (t: string) => t.replace(/\\/g, "\\\\").replace(/:/g, "\\:").replace(/'/g, "\u2019").replace(/%/g, "\\%");
