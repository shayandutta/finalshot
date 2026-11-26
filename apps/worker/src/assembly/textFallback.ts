/**
 * Gap #12 at assembly + the keyframe composite (ffmpeg only, no new dependency): the planned words drawn onto frames
 * with the brand fonts through textRaster (the same path as title cards and motion graphics). See
 * generation/textFallback.ts for the decision. Every function here is used only for a shot whose keyframe job carries a
 * textFallback record; a shot without spec.text never gets here.
 *  composite: per wrong line, a plate in the box's own colour (median of the box on the first frame: the sign's
 *             background) with the words in a contrast-checked colour, fitted to the box. Before the clip is touched the
 *             box's motion is measured (media/motion.ts, the same block flow as the near-still check): above
 *             NEAR_STILL_FLOW_PX the plate would slide off its sign, so the shot gets the caption instead.
 *  caption:   a designed lower-third caption (dark plate, bone text, the kit's font else Inter Tight) inside the platform
 *             safe zone, fading in over 0.25 s, for the whole shot.
 *             Never in the row of a planned social text overlay on the same shot (captionRow: the row above it, the
 *             safe zone's top row, or one block when the overlay already says the words).
 *  no_text:   nothing drawn; the record says so.
 */
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { overlayTop, SAFE_ZONES, type BrandFontId } from "@frameloop/shared";
import { greyFrames, motionOfFrames, NEAR_STILL_FLOW_PX } from "../media/motion";
import { padBox, type FrameBox, type TextFallbackKind, type TextFallbackRecord } from "../generation/textFallback";
import type { Deps } from "../deps";
import { keyframeTextFallbackOf } from "../generation/textFallback";
import { brandFontFor, brandKitFor, textOn, type KitPrisma } from "./brand";
import { brandFonts, overlayPx } from "./editor";
import { brandFontFile } from "./endCard";
import { rasterizeLine } from "./textRaster";

const run = promisify(execFile);

/** What was done to one shot at assembly (film job: request.textFallbacks[]). */
export interface TextFallbackApplied {
  shot: string;
  planned: TextFallbackKind;
  applied: TextFallbackKind;
  text: string[];
  reason: string;
  /** composite: the measured motion of each box on the clip (px per frame at 320 px wide; near-still below 0.06) */
  regionFlow?: number[];
  font?: string;
  garbledMayShow?: boolean;
  /** Leftovers L2: the caption's row next to a planned social overlay on the same shot (captionRow) */
  captionRow?: CaptionRow;
}

type Layer = { x: number; y: number; width: number; height: number; rgba: Buffer };

async function inTemp<T>(fn: (dir: string) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(join(tmpdir(), "textfb-"));
  try { return await fn(dir); } finally { await rm(dir, { recursive: true, force: true }); }
}

/** The font for drawn words: Inter Tight (sans) for in-world plates; a caption takes the kit's font when the film has one. Else the brand serif. */
export function fallbackFont(kitFont?: BrandFontId): string | undefined {
  return brandFontFor(kitFont ?? "inter-tight");
}

/** A box in pixels, even-aligned, inside the frame. Pure. */
export function boxPx(b: FrameBox, W: number, H: number): { x: number; y: number; w: number; h: number } {
  const x = Math.max(0, Math.floor(b.x * W)), y = Math.max(0, Math.floor(b.y * H));
  return { x, y, w: Math.max(2, Math.min(W - x, Math.ceil(b.w * W))), h: Math.max(2, Math.min(H - y, Math.ceil(b.h * H))) };
}

/** Median colour of a box in an rgb24 frame, as hex. Pure. */
export function medianColour(rgb: Buffer, W: number, box: { x: number; y: number; w: number; h: number }): string {
  const ch: number[][] = [[], [], []];
  for (let y = box.y; y < box.y + box.h; y++) for (let x = box.x; x < box.x + box.w; x++) {
    const i = (y * W + x) * 3;
    ch[0]!.push(rgb[i] ?? 0); ch[1]!.push(rgb[i + 1] ?? 0); ch[2]!.push(rgb[i + 2] ?? 0);
  }
  return ch.map((c) => { c.sort((a, b) => a - b); return (c[c.length >> 1] ?? 0).toString(16).padStart(2, "0"); }).join("");
}

const rgbOf = (hex: string): [number, number, number] => [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16)) as [number, number, number];

/**
 * The plate for one composited line: the box filled with `bg` (edges feathered 2 px), the words fitted inside (at most
 * 70% of the box height, 90% of its width) in the readable colour on it. Pure (fonts in memory).
 */
export function plateLayer(text: string, fontFile: string, px: { x: number; y: number; w: number; h: number }, bg: string): Layer {
  const fg = textOn(bg);
  const line = rasterizeLine(text, brandFonts(fontFile), Math.max(8, Math.round(px.h * 0.7)), Math.round(px.w * 0.94), fg);
  const [r, g, b] = rgbOf(bg);
  const rgba = Buffer.alloc(px.w * px.h * 4);
  const feather = 2;
  for (let y = 0; y < px.h; y++) for (let x = 0; x < px.w; x++) {
    const edge = Math.min(x, y, px.w - 1 - x, px.h - 1 - y);
    const i = (y * px.w + x) * 4;
    rgba[i] = r; rgba[i + 1] = g; rgba[i + 2] = b; rgba[i + 3] = edge >= feather ? 255 : Math.round((255 * (edge + 1)) / (feather + 1));
  }
  if (line) blit(rgba, px.w, px.h, line, Math.round((px.w - line.width) / 2), Math.round((px.h - line.height) / 2));
  return { x: px.x, y: px.y, width: px.w, height: px.h, rgba };
}

/** Alpha-blend an RGBA image onto an RGBA canvas (straight alpha). Pure. */
function blit(dst: Buffer, W: number, H: number, src: { width: number; height: number; rgba: Buffer }, ox: number, oy: number): void {
  for (let y = 0; y < src.height; y++) for (let x = 0; x < src.width; x++) {
    const dx = ox + x, dy = oy + y;
    if (dx < 0 || dy < 0 || dx >= W || dy >= H) continue;
    const s = (y * src.width + x) * 4, d = (dy * W + dx) * 4;
    const a = src.rgba[s + 3]! / 255;
    if (!a) continue;
    for (let c = 0; c < 3; c++) dst[d + c] = Math.round(src.rgba[s + c]! * a + dst[d + c]! * (1 - a));
    dst[d + 3] = Math.max(dst[d + 3]!, src.rgba[s + 3]!);
  }
}

/**
 * Leftovers L2: where the caption goes when the same shot also has a planned social text overlay (plan.overlays, drawn
 * by the editor in the lower-third row, overlayTop). Decided in code, never both in one row:
 *  - "lower":         no overlay on the shot (or it cannot be drawn): the caption's own lower-third row (as before);
 *  - "merged":        the overlay already says the caption's words (same words, case and punctuation aside): ONE block,
 *                     the overlay; the caption is not drawn;
 *  - "above_overlay": the caption sits in the row just above the overlay line (a gap of 1.5 % of the height);
 *  - "top":           no room above the overlay inside the safe zone: the caption goes to the safe zone's top row.
 * Pure.
 */
export type CaptionRow = "lower" | "above_overlay" | "top" | "merged";
const wordsOf = (t: string) => t.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
export function captionRow(W: number, H: number, captionH: number, caption: string, overlay?: { text: string; lineH: number }): { row: CaptionRow; topPx?: number } {
  if (!overlay) return { row: "lower", topPx: Math.round(H * overlayTop(W, H, captionH)) };
  const c = wordsOf(caption), o = wordsOf(overlay.text);
  if (c && (o === c || o.includes(c))) return { row: "merged" };
  const zone = SAFE_ZONES[H > W ? "9:16" : W === H ? "1:1" : "16:9"]!;
  const overlayTopPx = Math.round(H * overlayTop(W, H, overlay.lineH));
  const above = overlayTopPx - Math.round(H * 0.015) - captionH;
  if (above >= Math.round(H * zone.top)) return { row: "above_overlay", topPx: above };
  return { row: "top", topPx: Math.round(H * zone.top) };
}

/** The overlay line's height as the editor draws it (brand font at overlayPx), or undefined when it cannot be drawn. */
export function overlayLineHeight(text: string, W: number, H: number, fontFile: string | undefined = brandFontFile()): number | undefined {
  if (!fontFile) return undefined;
  try { return rasterizeLine(text, brandFonts(fontFile), overlayPx(W, H), W, [0xf2, 0xee, 0xe6])?.height; } catch { return undefined; }
}

/**
 * The caption: one line, bone on a dark rounded plate (alpha 0.72), in the row captionRow picks (the lower third in the
 * safe zone when the shot has no overlay). Null when it cannot be drawn or the overlay already carries the words. Pure.
 */
export function captionLayer(text: string, fontFile: string, W: number, H: number, overlay?: { text: string; lineH: number }): (Layer & { row: CaptionRow }) | null {
  const px = Math.round(Math.min(H / 15, W / 13));
  const line = rasterizeLine(text, brandFonts(fontFile), px, Math.round(W * 0.8), [0xf2, 0xee, 0xe6]);
  if (!line) return null;
  const padX = Math.round(px * 0.6), padY = Math.round(px * 0.3), radius = Math.round(px * 0.35);
  const w = line.width + 2 * padX, h = line.height + 2 * padY;
  const place = captionRow(W, H, h, text, overlay);
  if (place.row === "merged") return null;
  const rgba = Buffer.alloc(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    // rounded corners: outside the corner circles = transparent
    const cx = x < radius ? radius - x : x >= w - radius ? x - (w - radius - 1) : 0;
    const cy = y < radius ? radius - y : y >= h - radius ? y - (h - radius - 1) : 0;
    if (cx && cy && cx * cx + cy * cy > radius * radius) continue;
    const i = (y * w + x) * 4;
    rgba[i] = 0x1c; rgba[i + 1] = 0x1a; rgba[i + 2] = 0x17; rgba[i + 3] = 184;
  }
  blit(rgba, w, h, line, padX, padY);
  return { x: Math.round((W - w) / 2), y: place.topPx!, width: w, height: h, rgba, row: place.row };
}

async function probeSize(file: string): Promise<{ width: number; height: number; audio: boolean }> {
  const { stdout } = await run("ffprobe", ["-v", "error", "-show_entries", "stream=codec_type,width,height", "-of", "json", file]);
  const j = JSON.parse(stdout) as { streams: { codec_type: string; width?: number; height?: number }[] };
  const v = j.streams.find((s) => s.codec_type === "video")!;
  return { width: v.width!, height: v.height!, audio: j.streams.some((s) => s.codec_type === "audio") };
}

async function firstFrameRgb(file: string, W: number, H: number): Promise<Buffer> {
  const { stdout } = await run("ffmpeg", ["-v", "error", "-i", file, "-frames:v", "1", "-vf", "format=rgb24", "-f", "rawvideo", "-"], { encoding: "buffer", maxBuffer: W * H * 3 + 1024 }) as unknown as { stdout: Buffer };
  return stdout;
}

/** Overlay layers on a video (whole duration; `fadeSec` fades them in) or an image; audio copied. */
async function overlayLayers(dir: string, input: string, layers: Layer[], out: string, opts: { image: boolean; audio: boolean; fadeSec?: number }): Promise<void> {
  const inputs = ["-i", input];
  const filters: string[] = [];
  let last = "0:v";
  for (const [i, l] of layers.entries()) {
    const f = join(dir, `layer${i}.rgba`);
    await writeFile(f, l.rgba);
    inputs.push("-f", "rawvideo", "-pix_fmt", "rgba", "-s", `${l.width}x${l.height}`, "-i", f);
    const loop = opts.image ? "" : ",loop=loop=-1:size=1:start=0,setpts=N/FRAME_RATE/TB";
    const fade = !opts.image && opts.fadeSec ? `,fade=t=in:st=0:d=${opts.fadeSec}:alpha=1` : "";
    filters.push(`[${i + 1}:v]format=rgba${loop}${fade}[l${i}]`, `[${last}][l${i}]overlay=x=${l.x}:y=${l.y}${opts.image ? ":format=rgb" : ":shortest=1"}[o${i}]`);
    last = `o${i}`;
  }
  filters.push(`[${last}]${opts.image ? "format=rgb24" : "format=yuv420p"}[v]`);
  const enc = opts.image ? ["-frames:v", "1"] : ["-c:v", "libx264", "-preset", "medium", "-crf", "18", ...(opts.audio ? ["-map", "0:a", "-c:a", "copy"] : []), "-movflags", "+faststart"];
  await run("ffmpeg", ["-v", "error", "-y", ...inputs, "-filter_complex", filters.join(";"), "-map", "[v]", ...enc, out]);
}

/** The composite plates for an image or a clip's first frame: the colour from the read box (the sign), drawn padded. */
async function plates(file: string, W: number, H: number, regions: NonNullable<TextFallbackRecord["regions"]>, font: string): Promise<Layer[]> {
  const rgb = await firstFrameRgb(file, W, H);
  return regions.map((r) => plateLayer(r.text, font, boxPx(padBox(r.box), W, H), medianColour(rgb, W, boxPx(r.box, W, H))));
}

/** The keyframe composite (gap #12 a): the planned words drawn in their boxes on the PNG. Throws without a font. */
export async function compositeKeyframe(png: Buffer, regions: NonNullable<TextFallbackRecord["regions"]>, opts: { fontFile?: string | null } = {}): Promise<Buffer> {
  const font = opts.fontFile === undefined ? fallbackFont() : opts.fontFile;
  if (!font) throw new Error("no brand font found (Inter Tight / Instrument Serif)");
  return inTemp(async (dir) => {
    const f = join(dir, "in.png");
    await writeFile(f, png);
    const { width, height } = await probeSize(f);
    const out = join(dir, "out.png");
    await overlayLayers(dir, f, await plates(f, width, height, regions, font), out, { image: true, audio: false });
    return readFile(out);
  });
}

/** How much each box moves in the clip (mean block flow inside the box, px/frame at 320 px wide). */
export async function regionFlows(clip: Buffer, boxes: FrameBox[]): Promise<number[]> {
  const { frames, width, height } = await greyFrames(clip);
  return boxes.map((b) => {
    const p = boxPx(b, width, height);
    const crop = frames.map((f) => { const c = new Uint8Array(p.w * p.h); for (let y = 0; y < p.h; y++) c.set(f.subarray((p.y + y) * width + p.x, (p.y + y) * width + p.x + p.w), y * p.w); return c; });
    return motionOfFrames(crop, p.w, p.h).flowMean;
  });
}

/**
 * One shot's clip with its text fallback applied. composite -> measured, then plates (or the caption when a box moves);
 * caption -> the caption (or no_text without a font); no_text -> untouched. Errors propagate (the caller keeps the clip).
 */
export async function applyTextFallback(clip: Buffer, rec: TextFallbackRecord, shot: string, opts: { kitFont?: BrandFontId; threshold?: number; fontFile?: string | null; overlay?: { text: string; fontFile?: string | null } } = {}): Promise<{ clip: Buffer; applied: TextFallbackApplied }> {
  const base: Omit<TextFallbackApplied, "applied" | "reason"> = { shot, planned: rec.kind, text: rec.text, ...(rec.garbledMayShow ? { garbledMayShow: true } : {}) };
  let kind: TextFallbackKind = rec.kind;
  let reason = rec.reason;
  let regionFlow: number[] | undefined;
  if (kind === "composite") {
    regionFlow = await regionFlows(clip, rec.regions!.map((r) => padBox(r.box)));
    const limit = opts.threshold ?? NEAR_STILL_FLOW_PX;
    if (regionFlow.some((v) => v >= limit)) {
      kind = "caption";
      reason = `the text's box moves in the clip (flow ${regionFlow.join(", ")} >= ${limit}): a plate would slide off it, so a caption instead; the garbled words may still show in the picture`;
      base.garbledMayShow = true;
    }
  }
  // the in-world plate in the neutral sans (as on the keyframe), the caption in the kit's font; fontFile: tests pin the
  // font (null = none found)
  const font = opts.fontFile === undefined ? fallbackFont(kind === "caption" ? opts.kitFont : undefined) : opts.fontFile ?? undefined;
  if (font) base.font = font.replace(/^.*[\\/]/, "");
  if (kind !== "no_text" && !font) {
    kind = "no_text";
    reason = `no brand font found to draw "${rec.text.join(", ")}": nothing drawn${rec.noTextRedraw?.kept ? " (the keyframe was redrawn with no legible writing)" : ""}`;
  }
  if (kind === "no_text") return { clip, applied: { ...base, applied: kind, reason, ...(regionFlow ? { regionFlow } : {}) } };
  const out = await inTemp(async (dir) => {
    const f = join(dir, "in.mp4");
    await writeFile(f, clip);
    const { width, height, audio } = await probeSize(f);
    let layers: Layer[];
    if (kind === "composite") layers = await plates(f, width, height, rec.regions!, font!);
    else {
      // Leftovers L2: never in the same row as the shot's planned social overlay (the editor draws it later)
      const words = rec.text.join(" · ");
      const lineH = opts.overlay ? overlayLineHeight(opts.overlay.text, width, height, opts.overlay.fontFile === undefined ? brandFontFile() : opts.overlay.fontFile ?? undefined) : undefined;
      const over = opts.overlay && lineH ? { text: opts.overlay.text, lineH } : undefined;
      if (over && captionRow(width, height, 1, words, over).row === "merged") return "merged" as const;
      const cap = captionLayer(words, font!, width, height, over);
      if (cap) base.captionRow = cap.row;
      layers = cap ? [cap] : [];
    }
    if (!layers.length) return null;
    const o = join(dir, "out.mp4");
    await overlayLayers(dir, f, layers, o, { image: false, audio, ...(kind === "caption" ? { fadeSec: 0.25 } : {}) });
    return readFile(o);
  });
  if (out === "merged") return { clip, applied: { ...base, applied: kind, captionRow: "merged", reason: `${reason}; the shot's text overlay already says these words: one block (the overlay), no second caption`, ...(regionFlow ? { regionFlow } : {}) } };
  if (!out) return { clip, applied: { ...base, applied: "no_text", reason: `the caption could not be drawn: ${reason}`, ...(regionFlow ? { regionFlow } : {}) } };
  return { clip: out, applied: { ...base, applied: kind, reason, ...(regionFlow ? { regionFlow } : {}) } };
}

/**
 * The film's shots: each shot whose keyframe job carries a text fallback gets it applied to its clip (in place in
 * `clips`). Shots without one are not touched (one edge + job read each). A failure keeps that clip as it is, recorded.
 */
export async function textFallbacksForFilm(deps: Pick<Deps, "prisma">, projectId: string, ordered: { id: string; planKey: string | null }[], clips: Buffer[]): Promise<TextFallbackApplied[]> {
  const applied: TextFallbackApplied[] = [];
  let kitFont: BrandFontId | undefined | null = null; // read once, only when a shot needs it
  let overlays: { shotId: string; text: string }[] | null = null; // the plan's social text overlays, read once likewise
  for (const [i, s] of ordered.entries()) {
    const rec = await keyframeTextFallbackOf(deps.prisma, s.id);
    if (!rec) continue;
    const shot = s.planKey ?? s.id;
    if (kitFont === null) kitFont = (await brandKitFor(deps.prisma as unknown as KitPrisma, projectId).catch(() => null))?.kit.font;
    if (overlays === null) overlays = await planOverlays(deps, projectId);
    const overlay = overlays.find((o) => o.shotId === shot);
    try {
      const r = await applyTextFallback(clips[i]!, rec, shot, { ...(kitFont ? { kitFont } : {}), ...(overlay ? { overlay: { text: overlay.text } } : {}) });
      clips[i] = r.clip;
      applied.push(r.applied);
    } catch (err) {
      applied.push({ shot, planned: rec.kind, applied: "no_text", text: rec.text, reason: `the ${rec.kind} failed (${(err as Error).message.slice(0, 200)}): the clip is kept as made`, garbledMayShow: !rec.noTextRedraw?.kept });
    }
  }
  return applied;
}

/** The plan's social text overlays (plan.overlays: the editor draws them on their shots), [] when none or unreadable. */
async function planOverlays(deps: Pick<Deps, "prisma">, projectId: string): Promise<{ shotId: string; text: string }[]> {
  let plan: unknown = null;
  try { plan = (await deps.prisma.quickstartSession.findFirst({ where: { projectId }, orderBy: { createdAt: "desc" }, select: { plan: true } }))?.plan; } catch { plan = null; }
  const o = (plan as { overlays?: unknown } | null | undefined)?.overlays;
  return Array.isArray(o) ? o.filter((x): x is { shotId: string; text: string } => !!x && typeof x.shotId === "string" && typeof x.text === "string") : [];
}
