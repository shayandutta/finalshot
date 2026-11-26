/**
 * Ads gap #9 (docs/ADS_GAP_ANALYSIS.md): typed motion-graphics scenes, the 2.5D explainer half of a SaaS brand film
 * (reference ad A): a kinetic headline, a glass UI card, a split (live footage + text) and a logo sting. Pure: the
 * schemas, the brand palette (contrast-checked) and the aspect-aware layouts. The worker renders them with ffmpeg
 * (apps/worker/src/assembly/motion.ts); a plan carries them as `plan.graphics` (set by code / the planner later).
 */
import { z } from "zod";
import { SAFE_ZONES } from "./adMode";
import { contrastRatio, readableText, type BrandKit } from "./brandKit";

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
   * else the brand background); absent / "solid" = the original see-through white panel; "liquid" (glass v2) = a thick
   * lens: what is behind bends at the rim (displacement from the panel's SDF), rim light, chromatic fringes, frost */
  glass: z.enum(["solid", "blur", "liquid"]).optional(),
  /** gap #13: "line" draws every row icon as a line icon (the 5 original glyphs too); absent = the original look */
  iconStyle: z.enum(["fill", "line"]).optional(),
  depth: Depth,
  sec: Sec(3),
});
/** Live footage (a frame or a clip) on one side, kinetic text on the other (9:16: footage on top, text below). */
export const SplitScene = z.object({ kind: z.literal("split"), lines: z.array(Line).min(1).max(2), footageSide: z.enum(["left", "right"]).default("left"), depth: Depth, sec: Sec(3) });
/** The logo scales and fades in on the brand colour, the tagline rises under it. Without a logo the brand name stands in. */
export const LogoStingScene = z.object({ kind: z.literal("logo_sting"), tagline: z.string().trim().max(60).optional(), name: z.string().trim().max(40).optional(), sec: Sec(2.5) });

// ---- glass v2: the glass UI kit (typed components floating over a shot) ----

const UiText = z.string().trim().min(1).max(32);
const UiCount = z.number().int().min(0).max(9999);
/** Badge fills (count pills). "accent" = the brand's primary colour; the number's colour is contrast-checked. */
export const BADGE_COLOURS = { red: "ff3b30", blue: "0a84ff", green: "30d158" } as const;
const BadgeColour = z.enum(["red", "blue", "green", "accent"]);
export type BadgeColour = z.infer<typeof BadgeColour>;
const UiPlace = {
  /** the item's centre as fractions of the frame (0..1); absent = the auto layout (glassUiLayout) */
  at: z.object({ x: z.number().min(0).max(1), y: z.number().min(0).max(1) }).optional(),
  /** a multiplier of the item's natural size */
  scale: z.number().min(0.5).max(2.5).optional(),
  /** the depth plane under the parallax camera (scene depth: true); absent = from the layout */
  plane: z.enum(["far", "mid", "near"]).optional(),
};
/**
 * One component of a glass UI scene. Every item but label and badge sits on its own glass panel (liquid or blur):
 * panel (title + text; shape wide (default) / tall (phone-shaped) / square), toggle (label + on/off switch in the brand colour), badge (a count pill), button, search
 * pill, chat bubble (with an optional count badge), stat card (title, value, small bar chart), widget (title, big
 * value, subtitle), app_icon (a thick glossy tile with a line icon or the brand logo, optional badge), label (small
 * text in a frame corner, no panel).
 */
export const GlassUiItem = z.discriminatedUnion("type", [
  z.object({ type: z.literal("panel"), title: UiText.optional(), text: z.string().trim().min(1).max(60).optional(), shape: z.enum(["wide", "tall", "square"]).optional(), ...UiPlace }),
  z.object({ type: z.literal("toggle"), label: UiText, on: z.boolean().default(true), icon: z.enum(MOTION_ICONS).optional(), ...UiPlace }),
  z.object({ type: z.literal("badge"), count: UiCount, colour: BadgeColour.default("red"), ...UiPlace }),
  z.object({ type: z.literal("button"), label: UiText, icon: z.enum(MOTION_ICONS).optional(), filled: z.boolean().default(false), ...UiPlace }),
  z.object({ type: z.literal("search"), placeholder: UiText.default("Search"), ...UiPlace }),
  z.object({ type: z.literal("chat"), text: z.string().trim().min(1).max(60), badge: UiCount.optional(), badgeColour: BadgeColour.default("red"), ...UiPlace }),
  z.object({ type: z.literal("stat"), title: UiText, value: UiText, bars: z.array(z.number().min(0).max(1e9)).min(2).max(12), highlight: z.number().int().min(0).max(11).optional(), ...UiPlace }),
  z.object({ type: z.literal("widget"), title: UiText, value: UiText, subtitle: UiText.optional(), icon: z.enum(MOTION_ICONS).optional(), ...UiPlace }),
  z.object({ type: z.literal("app_icon"), glyph: z.union([z.enum(MOTION_ICONS), z.literal("logo")]).default("logo"), badge: UiCount.optional(), badgeColour: BadgeColour.default("red"), ...UiPlace }),
  z.object({ type: z.literal("label"), text: UiText, corner: z.enum(["tl", "tr", "bl", "br"]), ...UiPlace }),
]);
export type GlassUiItem = z.infer<typeof GlassUiItem>;
/**
 * Glass v2 (optional, never set by default): up to 8 glass UI components floating over the shot (the frame of the
 * shot it follows, else the brand background). glass: "liquid" (refraction, rim light) or "blur" (frosted, the gap
 * #13 look); tone: "light" (white glass, dark text) or "dark" (smoked glass, light text); frost: how much the glass
 * blurs (default: frosted panels, clear app icons); depth: the items float on different planes under the parallax camera.
 */
export const GlassUiScene = z.object({
  kind: z.literal("glass_ui"),
  items: z.array(GlassUiItem).min(1).max(8),
  glass: z.enum(["liquid", "blur"]).default("liquid"),
  tone: z.enum(["light", "dark"]).default("light"),
  frost: z.enum(["clear", "soft", "frosted"]).optional(),
  depth: Depth,
  sec: Sec(3.5),
});

export const MotionScene = z.discriminatedUnion("kind", [HeadlineScene, CardScene, SplitScene, LogoStingScene, GlassUiScene]);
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

// ---- glass v2: liquid glass and the glass UI kit layout ----

export type GlassTone = "light" | "dark";
export type GlassFrost = "clear" | "soft" | "frosted";
export interface LiquidGlassLook {
  /** the rim band (px) where the glass bends what is behind it; no bending further in */
  bezel: number;
  /** the largest displacement, at the rim (px; the 8-bit map holds +-127) */
  strength: number;
  /** red bends this share more, blue this share less (chromatic fringes at the rim) */
  chroma: number;
  /** frost: Gaussian sigma (px) of what shows through */
  sigma: number;
  brightness: number; saturation: number;
  /** the body tint (hex) and its alpha top -> bottom */
  fill: string; fillTop: number; fillBottom: number;
  /** rim light: top-left specular alpha and its band width (px), the bottom-right dark edge alpha, the inner stroke alpha */
  highlight: number; rimW: number; darkEdge: number; stroke: number;
  /** inner glow alpha and width (px); drop shadow alpha, blur and offset (px); fine grain amplitude (alpha) */
  glow: number; glowW: number; shadow: number; shadowBlur: number; shadowOff: number; grain: number;
}

/**
 * The liquid glass look of a `w` x `h` panel in a `W` x `H` frame (pure). Thick (app icons): a wide bezel, stronger
 * bending, clear; else a thinner bezel, frosted. Scaled to the panel so a small pill and a big card read alike.
 * TUNING by eye against Shayan's 6 references: NOT MEASURED on a viewer.
 */
export function liquidGlassLook(W: number, H: number, w: number, h: number, o: { thick?: boolean; frost?: GlassFrost; tone?: GlassTone } = {}): LiquidGlassLook {
  const s = Math.min(w, h), m = Math.min(W, H);
  const thick = !!o.thick, dark = o.tone === "dark";
  const frost = o.frost ?? (thick ? "clear" : "frosted");
  const r1 = (v: number) => Math.round(v * 10) / 10;
  return {
    bezel: Math.max(6, Math.round(s * (thick ? 0.34 : 0.2))),
    strength: Math.min(100, Math.max(4, Math.round(s * (thick ? 0.16 : 0.09)))),
    chroma: 0.18,
    sigma: r1(frost === "clear" ? Math.max(0.8, m * 0.0015) : frost === "soft" ? Math.max(2, m * 0.007) : Math.max(4, m * 0.022)),
    brightness: dark ? -0.04 : 0.06,
    saturation: 1.35,
    fill: dark ? "14161e" : "ffffff",
    fillTop: dark ? 0.38 : thick ? 0.14 : 0.3,
    fillBottom: dark ? 0.46 : thick ? 0.06 : 0.22,
    highlight: 0.9, rimW: r1(Math.max(1.5, s * 0.035)), darkEdge: dark ? 0.4 : 0.24, stroke: 0.45,
    glow: thick ? 0.22 : 0.16, glowW: r1(Math.max(4, s * 0.14)),
    shadow: 0.24, shadowBlur: r1(Math.max(6, s * 0.1)), shadowOff: r1(Math.max(3, s * 0.05)), grain: 0.025,
  };
}

/** What a glass tone is meant to sit on (the backdrops its text is checked against): light glass on mid to bright footage, dark glass on dark to mid. */
export const GLASS_TONE_BACKDROPS: Record<GlassTone, readonly string[]> = { light: ["808080", "f0f0f0"], dark: ["1e1e1e", "808080"] };

/**
 * The text colour on glass of a tone (pure, contrast-checked): each candidate is checked against the glass over every
 * backdrop of the tone's range (the backdrop lifted by the look's brightness, then the tint at its mean alpha); the
 * first that reaches 3:1 (WCAG large text) on all of them, else the best. Returns the worst-case ratio.
 */
export function glassInk(tone: GlassTone, kit?: Pick<BrandKit, "colours"> | null): { hex: string; ratio: number } {
  const look = liquidGlassLook(1280, 720, 400, 200, { tone });
  const a = (look.fillTop + look.fillBottom) / 2;
  const lift = (hex: string) => hex.match(/../g)!.map((c) => Math.max(0, Math.min(255, Math.round(parseInt(c, 16) + look.brightness * 255))).toString(16).padStart(2, "0")).join("");
  const surfaces = GLASS_TONE_BACKDROPS[tone].map((b) => mix(lift(b), look.fill, a));
  const c = kit?.colours ?? MOTION_DEFAULT_COLOURS;
  const candidates = tone === "light" ? [c.text, "1c1a17"] : ["ffffff", c.bg];
  const worst = (hex: string) => Math.min(...surfaces.map((sf) => contrastRatio(hex, sf)));
  let best = { hex: candidates[0]!, ratio: worst(candidates[0]!) };
  for (const hex of candidates) {
    const r = worst(hex);
    if (r >= 3) return { hex, ratio: r };
    if (r > best.ratio) best = { hex, ratio: r };
  }
  return best;
}

/** A badge's fill and its number's colour (contrast-checked against the fill). */
export function badgeColours(colour: BadgeColour, kit?: Pick<BrandKit, "colours"> | null): { fill: string; text: string; ratio: number } {
  const fill = colour === "accent" ? (kit?.colours ?? MOTION_DEFAULT_COLOURS).primary : BADGE_COLOURS[colour];
  const t = readableText(fill, ["ffffff"]);
  return { fill, text: t.hex, ratio: t.ratio };
}

/** The UI unit: a tenth of the frame's short side (72 px at 720p). */
export const uiUnit = (W: number, H: number) => Math.min(W, H) / 10;

/** An item's natural size in px (before the auto layout fits the group to the safe zone) and its corner radius. Pure. */
export function glassItemSize(item: GlassUiItem, W: number, H: number): { w: number; h: number; radius: number } {
  const u = uiUnit(W, H) * (item.scale ?? 1);
  const chars = (t: string) => [...t].length;
  let w: number, h: number, r: number;
  switch (item.type) {
    case "panel": [w, h, r] = item.shape === "tall" ? [3, 5.8, 0.6] : item.shape === "square" ? [3.6, 3.6, 0.5] : [5.6, item.title && item.text ? 3 : 2.2, 0.42]; break;
    case "toggle": w = 4.4; h = 1.05; r = h / 2; break;
    case "badge": h = 0.62; w = Math.max(h, 0.4 + 0.26 * String(item.count).length); r = h / 2; break;
    case "button": h = 0.95; w = Math.min(5.5, 1.2 + 0.24 * chars(item.label) + (item.icon ? 0.7 : 0)); r = h / 2; break;
    case "search": w = 4.8; h = 0.95; r = h / 2; break;
    case "chat": w = Math.min(6, Math.max(3.4, 2.2 + 0.15 * chars(item.text))); h = chars(item.text) > 30 ? 1.85 : 1.3; r = 0.55; break;
    case "stat": w = 4.2; h = 3.3; r = 0.42; break;
    case "widget": w = 3.4; h = 2.7; r = 0.42; break;
    case "app_icon": w = 2.6; h = 2.6; r = 0.6; break;
    case "label": w = 0.3 + 0.2 * chars(item.text); h = 0.5; r = 0; break;
  }
  return { w: Math.round(w * u), h: Math.round(h * u), radius: Math.round(r * u) };
}

export interface GlassUiPlaced { index: number; rect: Rect; radius: number; plane: "far" | "mid" | "near" }
const fitRect = (r: Rect, z: Rect): Rect => ({ ...r, x: Math.round(Math.min(Math.max(r.x, z.x), z.x + Math.max(0, z.w - r.w))), y: Math.round(Math.min(Math.max(r.y, z.y), z.y + Math.max(0, z.h - r.h))) });

/**
 * Where each glass UI item goes (pure, frame px, in item order). Labels: stacked in their frame corner inside the safe
 * zone. Items with `at`: centred there, kept inside the safe zone. The rest: a floating masonry (2-3 columns on wide
 * frames, 1-2 on 9:16; each item to the shortest column), alternate columns offset for a staggered look, the whole
 * group scaled down when it would not fit the zone and centred in it. Planes: alternate columns near / mid (labels
 * mid), unless an item sets its own. Auto items never overlap each other; `at` items and labels may overlap them.
 */
export function glassUiLayout(W: number, H: number, items: GlassUiItem[]): GlassUiPlaced[] {
  const z = motionZone(W, H);
  const u = uiUnit(W, H);
  const gap = Math.round(u * 0.42);
  const sizes = items.map((it) => glassItemSize(it, W, H));
  const out: (GlassUiPlaced | undefined)[] = items.map(() => undefined);
  const cornerY: Record<string, number> = { tl: 0, tr: 0, bl: 0, br: 0 };
  const auto: number[] = [];
  items.forEach((it, i) => {
    const s = sizes[i]!;
    if (it.type === "label" && !it.at) {
      const left = it.corner.endsWith("l"), top = it.corner.startsWith("t");
      const dy = cornerY[it.corner]!;
      cornerY[it.corner] = dy + Math.round(s.h * 1.25);
      const rect = { x: left ? z.x : z.x + z.w - s.w, y: top ? z.y + dy : z.y + z.h - s.h - dy, w: s.w, h: s.h };
      out[i] = { index: i, rect: fitRect(rect, z), radius: 0, plane: it.plane ?? "mid" };
    } else if (it.at) {
      out[i] = { index: i, rect: fitRect({ x: Math.round(it.at.x * W - s.w / 2), y: Math.round(it.at.y * H - s.h / 2), w: s.w, h: s.h }, z), radius: s.radius, plane: it.plane ?? "near" };
    } else auto.push(i);
  });
  if (auto.length) {
    const tall = motionAspectOf(W, H) === "9:16";
    const n = auto.length;
    const ncols = tall ? (n >= 4 ? 2 : 1) : n <= 2 ? n : n <= 4 ? 2 : 3;
    const cols = Array.from({ length: ncols }, () => ({ idx: [] as number[], h: 0, w: 0 }));
    for (const i of auto) {
      const c = cols.reduce((b, col, k) => (col.h < cols[b]!.h ? k : b), 0);
      const col = cols[c]!;
      col.h += (col.idx.length ? gap : 0) + sizes[i]!.h;
      col.w = Math.max(col.w, sizes[i]!.w);
      col.idx.push(i);
    }
    const stagger = ncols > 1 ? Math.round(u * 0.5) : 0;
    const totalW = cols.reduce((s, c) => s + c.w, 0) + gap * (ncols - 1);
    const maxH = Math.max(...cols.map((c) => c.h)) + stagger;
    const fit = Math.min(1, z.w / totalW, z.h / maxH);
    let x = z.x + (z.w - totalW * fit) / 2;
    cols.forEach((col, c) => {
      const off = ncols > 1 ? (c % 2 ? stagger / 2 : -stagger / 2) * fit : 0;
      let y = z.y + (z.h - col.h * fit) / 2 + off;
      for (const i of col.idx) {
        const s = sizes[i]!;
        const w = Math.round(s.w * fit), h = Math.round(s.h * fit);
        out[i] = { index: i, rect: { x: Math.round(x + (col.w * fit - w) / 2), y: Math.round(y), w, h }, radius: Math.round(s.radius * fit), plane: items[i]!.plane ?? (c % 2 ? "mid" : "near") };
        y += h + gap * fit;
      }
      x += (col.w + gap) * fit;
    });
  }
  return out as GlassUiPlaced[];
}
