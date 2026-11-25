/**
 * Brand kit (docs/ADS_GAP_ANALYSIS.md checkpoint 14): one per user. Name, four colours, a font the renderer can draw, the
 * logo (a Library "logo" item) and a tagline. Brand finishing (apps/worker/src/assembly/brand.ts) uses it for the
 * packshot line, the brand end card and title cards; every text colour is contrast-checked against its background.
 * Stored in the BrandKit table (migration 20261125200000_brand_kit).
 */
import { z } from "zod";

/**
 * Fonts the brand cards can use: bundled, OFL-1.1, and drawable by the worker's own rasteriser (WOFF 1.0 / TTF). The
 * sans cuts are the static fontsource packages (@fontsource/inter-tight, @fontsource/outfit: they ship WOFF 1.0; the web
 * app's variable copies are WOFF2 only). `sans` marks the fonts a "sans" title card may use.
 */
export const BRAND_FONTS = [
  { id: "instrument-serif", label: "Instrument Serif", sans: false },
  { id: "instrument-serif-italic", label: "Instrument Serif Italic", sans: false },
  { id: "inter-tight", label: "Inter Tight", sans: true },
  { id: "outfit", label: "Outfit", sans: true },
] as const;
export type BrandFontId = (typeof BRAND_FONTS)[number]["id"];
const FONT_IDS = BRAND_FONTS.map((f) => f.id) as [BrandFontId, ...BrandFontId[]];
/** True for the sans brand fonts (Inter Tight, Outfit). */
export const isSansFont = (id: BrandFontId): boolean => BRAND_FONTS.some((f) => f.id === id && f.sans);

/** "#1A2B3C" / "1a2b3c" -> "1a2b3c"; 3-digit "#abc" -> "aabbcc". */
export const HexColour = z.string().trim().transform((s) => s.replace(/^#/, "").toLowerCase()).pipe(z.string().regex(/^([0-9a-f]{3}|[0-9a-f]{6})$/, "a hex colour like #1a2b3c"))
  .transform((s) => (s.length === 3 ? s.split("").map((c) => c + c).join("") : s));

export const BrandKitBody = z.object({
  name: z.string().trim().min(1).max(60),
  colours: z.object({ primary: HexColour, secondary: HexColour, text: HexColour, bg: HexColour }),
  font: z.enum(FONT_IDS).default("instrument-serif"),
  /** a Library item of kind "logo" (its photo is the logo); null = no logo */
  logoItemId: z.string().min(1).max(40).nullable().optional(),
  tagline: z.string().trim().max(80).default(""),
});
export type BrandKit = z.infer<typeof BrandKitBody>;

/** WCAG 2 relative luminance of a 6-digit hex colour. */
export function luminance(hex: string): number {
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(hex.replace(/^#/, "").slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** WCAG 2 contrast ratio (1..21). */
export function contrastRatio(a: string, b: string): number {
  const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p) as [number, number];
  return (x + 0.05) / (y + 0.05);
}

/** WCAG AA for large text (cards are big type); body text would need 4.5. */
export const CARD_MIN_CONTRAST = 3;
const INK = "1c1a17";
const BONE = "f2eee6";

/**
 * The text colour for a card on `bg`: the first of the brand's candidates (text, then primary, then secondary) that
 * reaches `min` contrast, else near-black or bone, whichever reads better. Pure.
 */
export function readableText(bg: string, candidates: string[], min = CARD_MIN_CONTRAST): { hex: string; ratio: number; fromKit: boolean } {
  for (const c of candidates) {
    const r = contrastRatio(c, bg);
    if (r >= min) return { hex: c, ratio: r, fromKit: true };
  }
  const ink = contrastRatio(INK, bg), bone = contrastRatio(BONE, bg);
  return ink >= bone ? { hex: INK, ratio: ink, fromKit: false } : { hex: BONE, ratio: bone, fromKit: false };
}

/** The kit's card colours: its background and a readable text colour on it. */
export function brandCardColours(kit: Pick<BrandKit, "colours">): { bg: string; text: string; ratio: number; fromKit: boolean } {
  const t = readableText(kit.colours.bg, [kit.colours.text, kit.colours.primary, kit.colours.secondary]);
  return { bg: kit.colours.bg, text: t.hex, ratio: t.ratio, fromKit: t.fromKit };
}

/** "1a2b3c" -> [26, 43, 60] */
export const hexRgb = (hex: string): [number, number, number] => [0, 2, 4].map((i) => parseInt(hex.replace(/^#/, "").slice(i, i + 2), 16)) as [number, number, number];
