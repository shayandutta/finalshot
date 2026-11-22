/**
 * Editor pass, one look (docs/EDITOR_PASS.md §4): colour match of each clip toward the hero shot, then
 * ONE grade over the whole film. Both are 3D LUTs computed here and applied by ffmpeg `lut3d`
 * (no new dependency). Pure functions: no ffmpeg, no files.
 */

export type Rgb = [number, number, number]; // 0..1, sRGB
export type Lab = [number, number, number];
/** Mean and spread (standard deviation) of L, a, b over a clip's sampled pixels. */
export interface LabStats { mean: Lab; std: Lab }

/** Colour match strength cap (EDITOR_PASS §4.2): a night shot never turns into a day shot. */
export const MATCH_STRENGTH_MAX = 0.6;
/** The spread ratio is kept inside this range so a flat clip is never stretched into noise. */
export const MATCH_SPREAD_RATIO: [number, number] = [0.5, 2];
export const LUT_SIZE = 33;

// ---------------------------------------------------------------------------------------------
// sRGB <-> CIE Lab (D65)
const toLinear = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const toGamma = (c: number) => (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055);
const WHITE: Rgb = [0.95047, 1, 1.08883];
const EPS = 216 / 24389, KAPPA = 24389 / 27;
const f = (t: number) => (t > EPS ? Math.cbrt(t) : (KAPPA * t + 16) / 116);
const fInv = (t: number) => (t ** 3 > EPS ? t ** 3 : (116 * t - 16) / KAPPA);

export function rgbToLab([r, g, b]: Rgb): Lab {
  const R = toLinear(r), G = toLinear(g), B = toLinear(b);
  const x = (0.4124564 * R + 0.3575761 * G + 0.1804375 * B) / WHITE[0];
  const y = (0.2126729 * R + 0.7151522 * G + 0.072175 * B) / WHITE[1];
  const z = (0.0193339 * R + 0.119192 * G + 0.9503041 * B) / WHITE[2];
  const fx = f(x), fy = f(y), fz = f(z);
  return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
}

export function labToRgb([L, a, b]: Lab): Rgb {
  const fy = (L + 16) / 116, fx = fy + a / 500, fz = fy - b / 200;
  const x = fInv(fx) * WHITE[0], y = (L > KAPPA * EPS ? fy ** 3 : L / KAPPA) * WHITE[1], z = fInv(fz) * WHITE[2];
  const R = 3.2404542 * x - 1.5371385 * y - 0.4985314 * z;
  const G = -0.969266 * x + 1.8760108 * y + 0.041556 * z;
  const B = 0.0556434 * x - 0.2040259 * y + 1.0572252 * z;
  const c = (v: number) => Math.min(1, Math.max(0, toGamma(Math.min(1, Math.max(0, v)))));
  return [c(R), c(G), c(B)];
}

/** Lab mean and spread of rgb24 pixels (any number of frames concatenated). */
export function labStats(rgb24: Uint8Array | Buffer): LabStats {
  const n = Math.floor(rgb24.length / 3);
  if (n === 0) throw new Error("no pixels to measure");
  const sum: Lab = [0, 0, 0], sq: Lab = [0, 0, 0];
  for (let i = 0; i < n; i++) {
    const lab = rgbToLab([rgb24[i * 3]! / 255, rgb24[i * 3 + 1]! / 255, rgb24[i * 3 + 2]! / 255]);
    for (let c = 0; c < 3; c++) { sum[c] = sum[c]! + lab[c]!; sq[c] = sq[c]! + lab[c]! * lab[c]!; }
  }
  const mean = sum.map((s) => s / n) as Lab;
  const std = sq.map((s, c) => Math.sqrt(Math.max(0, s / n - mean[c]! ** 2))) as Lab;
  return { mean, std };
}

/**
 * The colour transfer of one Lab value from a clip's stats toward the hero's (Reinhard-style mean/spread
 * transfer), blended in at `strength` (capped at MATCH_STRENGTH_MAX).
 */
export function matchLab(v: Lab, src: LabStats, hero: LabStats, strength: number): Lab {
  const s = Math.min(MATCH_STRENGTH_MAX, Math.max(0, strength));
  return v.map((x, c) => {
    const ratio = Math.min(MATCH_SPREAD_RATIO[1], Math.max(MATCH_SPREAD_RATIO[0], src.std[c]! > 1e-6 ? hero.std[c]! / src.std[c]! : 1));
    const t = (x - src.mean[c]!) * ratio + hero.mean[c]!;
    return x + s * (t - x);
  }) as Lab;
}

/** A 3D LUT, indexed lut[r][g][b] (flattened: ((r * n) + g) * n + b) -> rgb out, 0..1. */
export interface Lut { size: number; data: Float32Array }

function buildLut(n: number, fn: (rgb: Rgb) => Rgb): Lut {
  const data = new Float32Array(n * n * n * 3);
  for (let r = 0; r < n; r++) for (let g = 0; g < n; g++) for (let b = 0; b < n; b++) {
    const out = fn([r / (n - 1), g / (n - 1), b / (n - 1)]);
    data.set(out, ((r * n + g) * n + b) * 3);
  }
  return { size: n, data };
}

export const lutAt = (lut: Lut, r: number, g: number, b: number): Rgb => {
  const i = ((r * lut.size + g) * lut.size + b) * 3;
  return [lut.data[i]!, lut.data[i + 1]!, lut.data[i + 2]!];
};

/** The colour-match LUT of one clip toward the hero shot. */
export function matchLut(src: LabStats, hero: LabStats, strength = MATCH_STRENGTH_MAX, n = LUT_SIZE): Lut {
  return buildLut(n, (rgb) => labToRgb(matchLab(rgbToLab(rgb), src, hero, strength)));
}

// ---------------------------------------------------------------------------------------------
// A7 grade v2: a line-by-line port of modal/finish_core.py (GRADE, _tone, build_lut), so the film is
// graded by ffmpeg here with the SAME LUT the Modal finisher builds (parity test: look.test.ts).
export const GRADE_V2 = {
  contrast: 0.25, contrast_low: 0.06, shadow_lift: 0.035, pivot: 0.48, toe: 0.022,
  knee: 0.8, white: 0.97, saturation: 0.9, skin_saturation: 0.98, split: 0.012,
} as const;
type Grade = { [K in keyof typeof GRADE_V2]: number };

export function tone(y0: number, g: Grade = GRADE_V2): number {
  let y = Math.min(1, Math.max(0, y0));
  const p = g.pivot, a = 6.0;
  const sig = (v: number) => 1 / (1 + Math.exp(-a * (v - p)));
  const s = (sig(y) - sig(0)) / (sig(1) - sig(0));
  y = y + (y < p ? g.contrast_low : g.contrast) * (s - y);
  const lo = Math.min(1, Math.max(0, 1 - y / 0.4));
  y = y + g.shadow_lift * 6.75 * y * lo ** 2;
  const k = g.knee, w = g.white, top = 1 - k;
  const s_ = (top * (w - k)) / (top - (w - k));
  const over = Math.max(y - k, 0);
  if (y > k) y = k + over / (1 + over / s_);
  return g.toe + (1 - g.toe) * y;
}

const LUMA: Rgb = [0.2126, 0.7152, 0.0722];
const dot = (v: Rgb, w: Rgb) => v[0] * w[0] + v[1] * w[1] + v[2] * w[2];
const clamp01 = (v: number) => Math.min(1, Math.max(0, v));

export function gradeRgb(rgb: Rgb, g: Grade = GRADE_V2): Rgb {
  const luma = dot(rgb, LUMA);
  const newLuma = tone(luma, g);
  let out: Rgb = luma > 1e-4 ? (rgb.map((c) => c * (newLuma / Math.max(luma, 1e-4))) as Rgb) : [newLuma, newLuma, newLuma];
  const mx = Math.max(...rgb), mn = Math.min(...rgb);
  const d = Math.max(mx - mn, 1e-6);
  const [r, gg, b] = rgb;
  const mod6 = (v: number) => ((v % 6) + 6) % 6; // numpy % is a floor modulo
  const hue = (mx === r ? mod6((gg - b) / d) : mx === gg ? (b - r) / d + 2 : (r - gg) / d + 4) * 60;
  const skin = clamp01(1 - Math.abs(hue - 30) / 25) * (mx - mn > 0.02 ? 1 : 0);
  const sat = g.saturation + (g.skin_saturation - g.saturation) * skin;
  const ol = dot(out, LUMA);
  out = out.map((c) => ol + (c - ol) * sat) as Rgb;
  const wSh = clamp01(1 - newLuma / 0.35), wHi = clamp01((newLuma - 0.65) / 0.35), sp = g.split;
  const cool: Rgb = [-1, 0, 1], warm: Rgb = [1, 0.3, -1];
  return out.map((c, i) => clamp01(c + sp * wSh * cool[i]! + sp * wHi * warm[i]!)) as Rgb;
}

/** The A7 grade v2 LUT (33^3, like finish_core.build_lut). */
export const gradeLut = (n = LUT_SIZE, g: Grade = GRADE_V2): Lut => buildLut(n, (rgb) => gradeRgb(rgb, g));

/** .cube text (red fastest, as finish_core.lut_to_cube), loadable by ffmpeg lut3d. */
export function lutToCube(lut: Lut, title: string): string {
  const n = lut.size;
  const lines = [`TITLE "${title}"`, `LUT_3D_SIZE ${n}`, "DOMAIN_MIN 0 0 0", "DOMAIN_MAX 1 1 1"];
  for (let b = 0; b < n; b++) for (let g = 0; g < n; g++) for (let r = 0; r < n; r++) {
    const [x, y, z] = lutAt(lut, r, g, b);
    lines.push(`${x.toFixed(6)} ${y.toFixed(6)} ${z.toFixed(6)}`);
  }
  return lines.join("\n") + "\n";
}
