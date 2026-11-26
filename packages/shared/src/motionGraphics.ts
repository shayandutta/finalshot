/**
 * Ads gap #9 (docs/ADS_GAP_ANALYSIS.md): typed motion-graphics scenes, the 2.5D explainer half of a SaaS brand film
 * (reference ad A): a kinetic headline, a glass UI card, a split (live footage + text) and a logo sting. Pure: the
 * schemas, the brand palette (contrast-checked) and the aspect-aware layouts. The worker renders them with ffmpeg
 * (apps/worker/src/assembly/motion.ts); a plan carries them as `plan.graphics` (set by code / the planner later).
 */
import { z } from "zod";
import { SAFE_ZONES } from "./adMode";
import { readableText, type BrandKit } from "./brandKit";

/** The 5 filled glyphs (the original set) come first; the rest are line icons (gap #13: Lucide geometry, ISC/MIT). */
export const MOTION_ICONS = [
  "check", "star", "bolt", "dot", "plus",
  "speed", "security", "battery", "cloud", "chat", "camera", "location", "money", "calendar", "heart", "gift", "cart",
  "delivery", "leaf", "globe", "lock", "user", "team", "chart", "music", "play", "wifi", "phone", "mail", "search",
  "settings", "shield", "clock", "sparkles", "rocket", "trophy", "thumbs_up", "trending",
] as const;
/** The original filled glyphs: drawn filled unless a card asks for iconStyle "line"; every other icon is a line icon. */
export const FILLED_ICONS: readonly MotionIcon[] = ["check", "star", "bolt", "dot", "plus"];
export type MotionIcon = (typeof MOTION_ICONS)[number];

const Line = z.string().trim().min(1).max(48);
const Sec = (def: number) => z.number().min(1).max(8).default(def);

/**
 * Gap #13 depth (2.5D parallax, optional, default off): the background, a mid layer of soft shapes, the content and a
 * soft foreground move at different speeds under one eased camera move, with a slow push-in (and, on a card, a slight
 * perspective tilt). Absent = the flat scene, byte-identical to before.
 */
const Depth = z.boolean().optional();
/** 1-2 lines; the words rise and fade in one by one, hold, then rise away. `accent` = the line drawn in the primary colour. */
export const HeadlineScene = z.object({ kind: z.literal("headline"), lines: z.array(Line).min(1).max(2), accent: z.number().int().min(0).max(1).optional(), depth: Depth, sec: Sec(2.5) });
/** A rounded "glass" panel: a title and up to 3 rows (an icon slot + a line), the panel slides in, the rows follow. */
export const CardScene = z.object({
  kind: z.literal("card"),
  title: z.string().trim().min(1).max(40),
  rows: z.array(z.object({ text: z.string().trim().min(1).max(40), icon: z.enum(MOTION_ICONS).default("check") })).max(3).default([]),
  from: z.enum(["bottom", "right"]).default("bottom"),
  /** gap #13: "blur" = blur-behind glass: the card frosts what is behind it (the live footage when the renderer has it,
   * else the brand background); absent / "solid" = the original see-through white panel */
  glass: z.enum(["solid", "blur"]).optional(),
  /** gap #13: "line" draws every row icon as a line icon (the 5 original glyphs too); absent = the original look */
  iconStyle: z.enum(["fill", "line"]).optional(),
  depth: Depth,
  sec: Sec(3),
});
/** Live footage (a frame or a clip) on one side, kinetic text on the other (9:16: footage on top, text below). */
export const SplitScene = z.object({ kind: z.literal("split"), lines: z.array(Line).min(1).max(2), footageSide: z.enum(["left", "right"]).default("left"), depth: Depth, sec: Sec(3) });
/** The logo scales and fades in on the brand colour, the tagline rises under it. Without a logo the brand name stands in. */
export const LogoStingScene = z.object({ kind: z.literal("logo_sting"), tagline: z.string().trim().max(60).optional(), name: z.string().trim().max(40).optional(), sec: Sec(2.5) });

export const MotionScene = z.discriminatedUnion("kind", [HeadlineScene, CardScene, SplitScene, LogoStingScene]);
export type MotionScene = z.infer<typeof MotionScene>;
export type MotionSceneInput = z.input<typeof MotionScene>;

export const MOTION_TRANSITIONS = ["dissolve", "push", "cut"] as const;
export type MotionTransition = (typeof MOTION_TRANSITIONS)[number];

/** One graphics insert in a plan: after a shot (its cut) or at the end of the film (before an editor end card). */
export const PlanGraphic = z.object({
  afterShotId: z.string().min(1).max(40).optional(),
  atEnd: z.boolean().optional(),
  scene: MotionScene,
  transition: z.enum(MOTION_TRANSITIONS).default("dissolve"),
}).refine((g) => !!g.afterShotId !== !!g.atEnd, "a graphic needs exactly one of afterShotId / atEnd");
export type PlanGraphic = z.infer<typeof PlanGraphic>;
export const PlanGraphics = z.array(PlanGraphic).max(6);

/** plan.graphics read defensively: absent / empty / invalid -> [] (with the reason), so a film without it is untouched. */
export function planGraphicsOf(plan: unknown): { graphics: PlanGraphic[]; invalid?: string } {
  const raw = plan && typeof plan === "object" ? (plan as { graphics?: unknown }).graphics : undefined;
  if (raw === undefined || raw === null || (Array.isArray(raw) && !raw.length)) return { graphics: [] };
  const p = PlanGraphics.safeParse(raw);
  return p.success ? { graphics: p.data } : { graphics: [], invalid: p.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ").slice(0, 300) };
}

// ---- palette ----

export interface MotionPalette { bg: string; bg2: string; primary: string; secondary: string; text: string; accent: string; glass: string; cardText: string; onPrimary: string }
/** Defaults without a brand kit: the clean lavender / white motion design of reference ad A. */
export const MOTION_DEFAULT_COLOURS: BrandKit["colours"] = { primary: "6c4cf0", secondary: "b9a8ff", text: "1c1a17", bg: "f4f1fb" };

const mix = (a: string, b: string, t: number) => [0, 2, 4].map((i) => Math.round(parseInt(a.slice(i, i + 2), 16) * (1 - t) + parseInt(b.slice(i, i + 2), 16) * t).toString(16).padStart(2, "0")).join("");

/** Colours for every element, each text colour contrast-checked (WCAG large text, 3:1) against what it sits on. Pure. */
export function motionPalette(kit?: Pick<BrandKit, "colours"> | null): MotionPalette {
  const c = kit?.colours ?? MOTION_DEFAULT_COLOURS;
  const bg2 = mix(c.bg, c.primary, 0.12);
  const glass = mix(c.bg, "ffffff", 0.62); // the glass panel's look on the background (white at ~62%)
  const text = readableText(c.bg, [c.text, c.primary, c.secondary]).hex;
  const accent = readableText(c.bg, [c.primary, c.text]).hex;
  return { bg: c.bg, bg2, primary: c.primary, secondary: c.secondary, text, accent, glass, cardText: readableText(glass, [c.text, c.primary]).hex, onPrimary: readableText(c.primary, [c.bg, c.text, "ffffff"]).hex };
}

// ---- layout ----

export type MotionAspect = "16:9" | "9:16" | "1:1" | "4:3" | "2.39:1";
/** The frame's aspect family (for the safe zones and the layouts). */
export function motionAspectOf(W: number, H: number): MotionAspect {
  const r = W / H;
  if (r < 0.8) return "9:16";
  if (r < 1.15) return "1:1";
  if (r < 1.55) return "4:3";
  return r > 2 ? "2.39:1" : "16:9";
}
export interface Rect { x: number; y: number; w: number; h: number }
/** The safe zone in pixels (9:16 keeps clear of the platform UI: adMode SAFE_ZONES). */
export function motionZone(W: number, H: number): Rect {
  const z = SAFE_ZONES[motionAspectOf(W, H)]!;
  return { x: Math.round(W * z.left), y: Math.round(H * z.top), w: Math.round(W * (z.right - z.left)), h: Math.round(H * (z.bottom - z.top)) };
}

/** Headline: type size, the width a line may take, the vertical centre of the block. */
export function headlineLayout(W: number, H: number, lines: number): { px: number; maxW: number; cx: number; cy: number; lineGap: number } {
  const z = motionZone(W, H);
  const tall = motionAspectOf(W, H) === "9:16";
  const px = Math.round(Math.min(H / (lines > 1 ? 7.5 : 6), W / (tall ? 7 : 11)));
  return { px, maxW: z.w, cx: z.x + z.w / 2, cy: z.y + z.h / 2, lineGap: Math.round(px * 1.15) };
}

/** Card: the panel's rect, corner radius, padding and type sizes (rows stacked under the title). */
export function cardLayout(W: number, H: number, rows: number): { panel: Rect; radius: number; pad: number; titlePx: number; rowPx: number; rowH: number; icon: number } {
  const z = motionZone(W, H);
  const tall = motionAspectOf(W, H) === "9:16";
  const w = Math.round(Math.min(z.w, tall ? z.w : Math.max(W * 0.5, Math.min(z.w, H * 1.1))));
  const titlePx = Math.round(Math.min(w / 9, H / 11));
  const rowPx = Math.round(titlePx * 0.62);
  const pad = Math.round(titlePx * 0.7);
  const rowH = Math.round(rowPx * 1.9);
  const h = Math.min(z.h, Math.round(pad * 2 + titlePx * 1.3 + (rows ? pad * 0.5 + rows * rowH : 0)));
  return { panel: { x: Math.round(z.x + (z.w - w) / 2), y: Math.round(z.y + (z.h - h) / 2), w, h }, radius: Math.round(Math.min(w, h) * 0.08), pad, titlePx, rowPx, rowH, icon: Math.round(rowPx * 1.3) };
}

/** Split: the footage panel and the text area (side by side; 9:16 and 1:1 stack: footage on top). */
export function splitLayout(W: number, H: number, side: "left" | "right"): { footage: Rect; text: Rect; radius: number; stacked: boolean } {
  const z = motionZone(W, H);
  const a = motionAspectOf(W, H);
  const stacked = a === "9:16" || a === "1:1";
  const gap = Math.round(Math.min(W, H) * 0.04);
  if (stacked) {
    const fh = Math.round((z.h - gap) * 0.58);
    return { footage: { x: z.x, y: z.y, w: z.w, h: fh }, text: { x: z.x, y: z.y + fh + gap, w: z.w, h: z.h - fh - gap }, radius: Math.round(Math.min(W, H) * 0.03), stacked };
  }
  const fw = Math.round((z.w - gap) * 0.5);
  const footage = { x: side === "left" ? z.x : z.x + z.w - fw, y: z.y, w: fw, h: z.h };
  const text = { x: side === "left" ? z.x + fw + gap : z.x, y: z.y, w: z.w - fw - gap, h: z.h };
  return { footage, text, radius: Math.round(Math.min(W, H) * 0.03), stacked };
}

/** Logo sting: the box the logo fits in, the tagline's type size and top. */
export function stingLayout(W: number, H: number, hasTagline: boolean): { logo: Rect; taglinePx: number; taglineY: number } {
  const z = motionZone(W, H);
  const lw = Math.round(z.w * (motionAspectOf(W, H) === "9:16" ? 0.7 : 0.42));
  const lh = Math.round(z.h * (hasTagline ? 0.36 : 0.5));
  const logo = { x: Math.round(z.x + (z.w - lw) / 2), y: Math.round(z.y + z.h / 2 - lh * (hasTagline ? 0.7 : 0.5)), w: lw, h: lh };
  const taglinePx = Math.round(Math.min(H / 16, W / 18));
  return { logo, taglinePx, taglineY: logo.y + lh + Math.round(taglinePx * 0.6) };
}

/** Motion timing (seconds): the entrance, the per-word stagger, the exit. TUNING (by eye): NOT MEASURED on a viewer. */
export const MOTION_TIMING = { inSec: 0.55, staggerSec: 0.08, outSec: 0.4, transitionSec: 0.4 } as const;

// ---- gap #13: depth (parallax) and blur-behind glass ----

/**
 * Parallax amplitudes as a fraction of the frame width (each layer travels from +amp to -amp over the scene under one
 * eased camera move: far < mid < near < fore, so nearer layers move further), the push-in (scale gained by the end:
 * far and mid layers), the card's perspective tilt (fraction of its height) and the vertical share of the move.
 * TUNING by eye: NOT MEASURED on a viewer.
 */
export const DEPTH = { far: 0.006, mid: 0.018, near: 0.028, fore: 0.06, pushFar: 0.05, pushMid: 0.035, tilt: 0.035, vertical: 0.35 } as const;
export type DepthLayer = "far" | "mid" | "near" | "fore";

/** The eased camera position at `t` of a `sec` scene: -1 -> +1 (smoothstep: starts and ends at rest). Pure. */
export function cameraAt(t: number, sec: number): number {
  const u = Math.min(1, Math.max(0, t / sec));
  return -1 + 2 * u * u * (3 - 2 * u);
}
/** Pixel offset of a depth layer at `t` (x; y is DEPTH.vertical of it): +amp*W at the start -> -amp*W at the end. Pure. */
export function depthOffset(layer: DepthLayer, t: number, sec: number, W: number): { x: number; y: number } {
  const x = -DEPTH[layer] * W * cameraAt(t, sec);
  return { x, y: x * DEPTH.vertical };
}
/** Total travel of each depth layer over the scene, in px (pure; tested: strictly increasing far -> fore). */
export function depthTravel(W: number): Record<DepthLayer, number> {
  return { far: 2 * DEPTH.far * W, mid: 2 * DEPTH.mid * W, near: 2 * DEPTH.near * W, fore: 2 * DEPTH.fore * W };
}

/**
 * Blur-behind glass (the card's frosted panel): the blur radius (Gaussian sigma, px, scaled to the frame), the
 * brightness lift and saturation of what shows through, and the panel's white fill (top -> bottom alpha), lighter than
 * the solid panel's 0.66 -> 0.56 so the blurred footage reads through. TUNING by eye: NOT MEASURED on a viewer; the
 * card text contrast over arbitrary footage is NOT MEASURED (the fill keeps it near the solid panel on mid tones).
 */
export function blurGlassLook(W: number, H: number): { sigma: number; brightness: number; saturation: number; fillTop: number; fillBottom: number } {
  return { sigma: Math.max(4, Math.round(Math.min(W, H) * 0.028)), brightness: 0.05, saturation: 1.2, fillTop: 0.42, fillBottom: 0.34 };
}
