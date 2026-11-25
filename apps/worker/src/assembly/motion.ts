/**
 * Ads gap #9 (docs/ADS_GAP_ANALYSIS.md): the motion-graphics renderer. Each typed scene (packages/shared
 * motionGraphics.ts) becomes an mp4 segment at the film's size and fps, made by ffmpeg only (no new dependency):
 * the still layers are RGBA rasters from motionRaster.ts (text: the brand font via textRaster.ts, no drawtext), and
 * ffmpeg animates them: overlay x / y expressions with easing (ease-out cubic in, ease-in quad out), alpha fades,
 * a per-frame scale for the logo (ease-out back), a slow background drift. insertGraphics() joins segments into the
 * film with a cross-dissolve, a push or a cut (xfade / acrossfade). Every timing is TUNING: NOT MEASURED by eye.
 */
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { cardLayout, headlineLayout, hexRgb, MOTION_TIMING, motionPalette, MotionScene, splitLayout, stingLayout, type BrandFontId, type BrandKit, type MotionSceneInput, type MotionTransition } from "@frameloop/shared";
import { brandFontFor } from "./brand";
import { brandFonts } from "./editor";
import { background, blank, blit, fitSize, glassPanel, iconSlot, layoutWords, roundedMask, type Rgba } from "./motionRaster";
import { rasterizeLine, type Font } from "./textRaster";

const run = promisify(execFile);
const T = MOTION_TIMING;

/** ffmpeg expression: 0 -> 1 eased out (cubic) over [t0, t0 + d]. */
export const easeOut = (t0: number, d: number) => `(1-pow(1-clip((t-${t0.toFixed(3)})/${d.toFixed(3)},0,1),3))`;
/** ffmpeg expression: 0 -> 1 eased in (quadratic) over [t0, t0 + d]. */
export const easeIn = (t0: number, d: number) => `pow(clip((t-${t0.toFixed(3)})/${d.toFixed(3)},0,1),2)`;
/** ffmpeg expression: 0 -> 1 with a small overshoot (ease-out back), for the logo's scale. */
export const easeOutBack = (t0: number, d: number) => { const p = `(clip((t-${t0.toFixed(3)})/${d.toFixed(3)},0,1)-1)`; return `(1+2.70158*pow(${p},3)+1.70158*pow(${p},2))`; };

/** One animated layer: a raster (or a prepared ffmpeg input) placed at (x, y), moving from (x + dx, y + dy) eased in. */
interface Layer {
  img?: Rgba; source?: "footage" | "logo"; // a raster, or the scene's footage / logo file
  x: number; y: number; inAt: number; inSec?: number; dx?: number; dy?: number;
  outAt?: number; outSec?: number; outDx?: number; outDy?: number;
  scaleFrom?: number; // per-frame scale (from -> 1) about the layer's centre, with an overshoot
  boxW?: number; boxH?: number; // a scaled layer's full size (it stays centred on this box)
  ride?: Layer; // the motion of what the layer sits on (a card's rows ride on the panel)
}

export interface MotionRenderOpts {
  width: number; height: number; fps: number; audio: boolean;
  kit?: Pick<BrandKit, "colours" | "font"> | null;
  /** logo_sting: the logo image (PNG / JPEG); none -> the brand name as type */
  logo?: Buffer;
  /** split: the live footage (an image or a video file) */
  footage?: { file: Buffer; still: boolean };
}
export interface MotionRecord { kind: MotionScene["kind"]; sec: number; layers: number; words: number; textSkipped?: string }

async function inTemp<T>(fn: (dir: string) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(join(tmpdir(), "motion-"));
  try { return await fn(dir); } finally { await rm(dir, { recursive: true, force: true }); }
}

const fontCache = new Map<string, Font[]>();
function fontsFor(font: BrandFontId | undefined): { fonts: Font[] } | { skipped: string } {
  // no kit: Inter Tight (UI-style graphics read as sans); a kit font is used as chosen
  const file = brandFontFor(font ?? "inter-tight");
  if (!file) return { skipped: "no brand font file (END_CARD_FONT unset and @fontsource/instrument-serif not installed): text not drawn" };
  let f = fontCache.get(file);
  if (!f) { f = brandFonts(file); fontCache.set(file, f); }
  return f.length ? { fonts: f } : { skipped: `brand font ${file} unreadable: text not drawn` };
}

/** Words that rise and fade in one by one; the whole block rises away at `outAt` (when given). */
function wordLayers(words: ReturnType<typeof layoutWords>, at: number, rise: number, outAt?: number): Layer[] {
  return words.map((w) => ({ img: w.img, x: w.x, y: w.y, inAt: at + w.index * T.staggerSec, dy: rise, ...(outAt !== undefined ? { outAt, outDy: -rise * 0.6 } : {}) }));
}

/** The layers of a scene (pure apart from the font file read): positions in frame pixels, times in scene seconds. */
export function sceneLayers(scene: MotionScene, opts: MotionRenderOpts, fonts: Font[] | null): { bg: Rgba; layers: Layer[]; words: number } {
  const { width: W, height: H } = opts;
  const pal = motionPalette(opts.kit);
  const sec = scene.sec;
  const outAt = sec - T.outSec;
  const drift = (base: string, top: string) => background(Math.round(W * 1.06 / 2) * 2, Math.round(H * 1.06 / 2) * 2, base, top, pal.primary, pal.secondary);
  const layers: Layer[] = [];
  let words = 0;
  const rise = Math.round(H * 0.045);
  if (scene.kind === "headline") {
    const L = headlineLayout(W, H, scene.lines.length);
    if (fonts) {
      const px = fitSize(scene.lines, fonts, L.px, L.maxW);
      const colours = scene.lines.map((_, i) => hexRgb(i === scene.accent ? pal.accent : pal.text));
      const ws = layoutWords(scene.lines, fonts, px, colours, { cx: L.cx, cy: L.cy, lineGap: Math.round(px * 1.15) });
      layers.push(...wordLayers(ws, 0.15, rise, outAt));
      words = ws.length;
    }
    return { bg: drift(pal.bg, pal.bg2), layers, words };
  }
  if (scene.kind === "card") {
    const L = cardLayout(W, H, scene.rows.length);
    const { img, margin } = glassPanel(L.panel.w, L.panel.h, L.radius);
    const fromX = scene.from === "right" ? Math.round(W * 0.35) : 0, fromY = scene.from === "bottom" ? Math.round(H * 0.25) : 0;
    // the panel and everything on it move together (same easing), the rows follow with a stagger
    const move = { inAt: 0.1, inSec: 0.7, dx: fromX, dy: fromY, outAt, outDy: -Math.round(H * 0.05) };
    const panel = blank(img.width, img.height);
    blit(panel, img, 0, 0);
    if (fonts) {
      const tpx = fitSize([scene.title], fonts, L.titlePx, L.panel.w - L.pad * 2);
      const title = rasterizeLine(scene.title, fonts, tpx, 1e6, hexRgb(pal.cardText));
      if (title) { blit(panel, title, margin + L.pad - 2, margin + L.pad); words++; }
    }
    layers.push({ img: panel, x: L.panel.x - margin, y: L.panel.y - margin, ...move });
    const top = L.panel.y + L.pad + Math.round(L.titlePx * 1.3) + Math.round(L.pad * 0.5);
    scene.rows.forEach((row, i) => {
      const rowImg = blank(L.panel.w - L.pad * 2, L.rowH);
      blit(rowImg, iconSlot(row.icon, L.icon, hexRgb(pal.primary), hexRgb(pal.onPrimary)), 0, Math.round((L.rowH - L.icon) / 2));
      if (fonts) {
        const rpx = fitSize([row.text], fonts, L.rowPx, rowImg.width - L.icon * 1.5);
        const line = rasterizeLine(row.text, fonts, rpx, 1e6, hexRgb(pal.cardText));
        if (line) { blit(rowImg, line, Math.round(L.icon * 1.4), Math.round((L.rowH - line.height) / 2)); words++; }
      }
      // rows ride on the panel's motion and slide in from the left a little after it lands
      layers.push({ img: rowImg, x: L.panel.x + L.pad, y: top + i * L.rowH, inAt: 0.55 + i * 0.15, inSec: 0.45, dx: -Math.round(W * 0.03), outAt, outDy: -Math.round(H * 0.05), ride: { x: 0, y: 0, ...move } });
    });
    return { bg: drift(pal.bg, pal.bg2), layers, words };
  }
  if (scene.kind === "split") {
    const L = splitLayout(W, H, scene.footageSide);
    const fw = L.footage.w, fh = L.footage.h;
    const from = L.stacked ? { dx: 0, dy: -Math.round(H * 0.08) } : { dx: (scene.footageSide === "left" ? -1 : 1) * Math.round(W * 0.12), dy: 0 };
    const { img: frame, margin } = glassPanel(fw, fh, L.radius);
    layers.push({ img: frame, x: L.footage.x - margin, y: L.footage.y - margin, inAt: 0.05, inSec: 0.7, ...from });
    if (opts.footage) layers.push({ source: "footage", x: L.footage.x, y: L.footage.y, inAt: 0.05, inSec: 0.7, ...from });
    if (fonts) {
      const px = fitSize(scene.lines, fonts, Math.round(Math.min(L.text.h / 4, L.text.w / 7)), L.text.w * 0.92);
      const colours = scene.lines.map((_, i) => hexRgb(i === 1 ? pal.accent : pal.text));
      const ws = layoutWords(scene.lines, fonts, px, colours, L.stacked ? { cx: L.text.x + L.text.w / 2, cy: L.text.y + L.text.h / 2, lineGap: Math.round(px * 1.15) } : { x0: L.text.x + L.text.w * 0.04, cy: L.text.y + L.text.h / 2, lineGap: Math.round(px * 1.15) });
      layers.push(...wordLayers(ws, 0.45, rise, outAt));
      words = ws.length;
    }
    return { bg: drift(pal.bg, pal.bg2), layers, words };
  }
  // logo sting: on the brand colour
  const L = stingLayout(W, H, !!scene.tagline);
  const bg = drift(pal.primary, mixHex(pal.primary, "000000", 0.18));
  const logoAt = { x: L.logo.x, y: L.logo.y, inAt: 0.1, inSec: 0.8, scaleFrom: 0.82 };
  if (opts.logo) layers.push({ source: "logo", ...logoAt });
  else if (fonts) {
    const name = scene.name?.trim() || "";
    if (name) {
      const px = fitSize([name], fonts, Math.round(L.logo.h * 0.6), L.logo.w);
      const img = rasterizeLine(name, fonts, px, 1e6, hexRgb(pal.onPrimary));
      if (img) { layers.push({ ...logoAt, img, x: Math.round(L.logo.x + (L.logo.w - img.width) / 2), y: Math.round(L.logo.y + (L.logo.h - img.height) / 2) }); words++; }
    }
  }
  if (fonts && scene.tagline) {
    const px = fitSize([scene.tagline], fonts, L.taglinePx, W * 0.86);
    const img = rasterizeLine(scene.tagline, fonts, px, 1e6, hexRgb(pal.onPrimary));
    if (img) { layers.push({ img, x: Math.round((W - img.width) / 2), y: L.taglineY, inAt: 0.6, inSec: 0.6, dy: Math.round(H * 0.03) }); words++; }
  }
  return { bg, layers, words };
}

const mixHex = (a: string, b: string, t: number) => [0, 2, 4].map((i) => Math.round(parseInt(a.slice(i, i + 2), 16) * (1 - t) + parseInt(b.slice(i, i + 2), 16) * t).toString(16).padStart(2, "0")).join("");

/** The overlay position expressions of a layer (its own entrance + exit, plus the motion of what it rides on). */
export function positionExprs(l: Layer): { x: string; y: string } {
  const parts = (base: number, d: number | undefined, outD: number | undefined, m: Layer) => {
    let e = `${base}`;
    if (d) e += `+${d}*(1-${easeOut(m.inAt, m.inSec ?? T.inSec)})`;
    if (outD && m.outAt !== undefined) e += `+${outD}*${easeIn(m.outAt, m.outSec ?? T.outSec)}`;
    return e;
  };
  const ride = l.ride;
  const rx = ride ? parts(0, ride.dx, ride.outDx, ride) : "0", ry = ride ? parts(0, ride.dy, ride.outDy, ride) : "0";
  // a scaled layer stays centred on its box: shift by half the size it has not grown into yet
  const sx = l.scaleFrom !== undefined ? `+(${l.boxW ?? 0}-w)/2` : "", sy = l.scaleFrom !== undefined ? `+(${l.boxH ?? 0}-h)/2` : "";
  return { x: `${parts(l.x, l.dx, l.outDx, l)}+${rx}${sx}`, y: `${parts(l.y, l.dy, l.outDy, l)}+${ry}${sy}` };
}

/** Render one scene to an mp4 segment (the film's size, fps and audio layout; silent audio when `audio`). */
export async function renderScene(input: MotionSceneInput, opts: MotionRenderOpts): Promise<{ clip: Buffer; record: MotionRecord }> {
  const scene = MotionScene.parse(input);
  const { width: W, height: H, fps } = opts;
  const f = fontsFor(opts.kit?.font);
  const fonts = "fonts" in f ? f.fonts : null;
  const { bg, layers, words } = sceneLayers(scene, opts, fonts);
  const sec = scene.sec;
  return inTemp(async (dir) => {
    const inputs: string[] = [];
    const filters: string[] = [];
    let n = 0;
    const raw = async (img: Rgba, name: string) => {
      const p = join(dir, `${name}.rgba`);
      await writeFile(p, img.rgba);
      inputs.push("-f", "rawvideo", "-pix_fmt", "rgba", "-s", `${img.width}x${img.height}`, "-i", p);
      return n++;
    };
    const b = await raw(bg, "bg");
    // the background drifts slowly (a few px a second) so the frame is never dead still
    filters.push(`[${b}:v]loop=loop=-1:size=1:start=0,setpts=N/${fps}/TB,trim=duration=${sec},crop=${W}:${H}:x='(iw-ow)*(0.5+0.5*sin(t*0.5))':y='(ih-oh)*(0.5+0.5*cos(t*0.4))'[base]`);
    let last = "base";
    for (let i = 0; i < layers.length; i++) {
      const l = layers[i]!;
      let src: string;
      if (l.img) {
        const k = await raw(l.img, `l${i}`);
        src = `[${k}:v]format=rgba,loop=loop=-1:size=1:start=0,setpts=N/${fps}/TB`;
      } else if (l.source === "footage" && scene.kind === "split" && opts.footage) {
        const L = splitLayout(W, H, scene.footageSide);
        const p = join(dir, "footage");
        await writeFile(p, opts.footage.file);
        inputs.push(...(opts.footage.still ? ["-loop", "1", "-framerate", String(fps)] : ["-stream_loop", "-1"]), "-t", String(sec), "-i", p);
        const fk = n++;
        const mp = join(dir, "mask.gray");
        await writeFile(mp, roundedMask(L.footage.w, L.footage.h, L.radius));
        inputs.push("-f", "rawvideo", "-pix_fmt", "gray", "-s", `${L.footage.w}x${L.footage.h}`, "-i", mp);
        const mk = n++;
        filters.push(`[${mk}:v]loop=loop=-1:size=1:start=0,setpts=N/${fps}/TB[mask${i}]`);
        src = `[${fk}:v]fps=${fps},scale=${L.footage.w}:${L.footage.h}:force_original_aspect_ratio=increase,crop=${L.footage.w}:${L.footage.h},setsar=1,format=rgba,setpts=N/${fps}/TB[fr${i}];[fr${i}][mask${i}]alphamerge`;
      } else if (l.source === "logo" && scene.kind === "logo_sting" && opts.logo) {
        const L = stingLayout(W, H, !!scene.tagline);
        const p = join(dir, "logo");
        await writeFile(p, opts.logo);
        inputs.push("-loop", "1", "-framerate", String(fps), "-t", String(sec), "-i", p);
        src = `[${n++}:v]scale=w=${L.logo.w}:h=${L.logo.h}:force_original_aspect_ratio=decrease,format=rgba,setpts=N/${fps}/TB`;
        l.boxW = L.logo.w; l.boxH = L.logo.h;
      } else continue;
      if (l.scaleFrom !== undefined) {
        // per-frame scale (from -> 1 with an overshoot); the overlay re-centres it on its box every frame
        src += `,scale=w='max(2,trunc(iw*(${l.scaleFrom}+${(1 - l.scaleFrom).toFixed(3)}*${easeOutBack(l.inAt, l.inSec ?? T.inSec)})/2)*2)':h=-2:eval=frame`;
        if (l.img) { l.boxW = l.img.width; l.boxH = l.img.height; }
      }
      const inSec = l.inSec ?? T.inSec;
      src += `,fade=t=in:st=${l.inAt.toFixed(3)}:d=${(inSec * 0.7).toFixed(3)}:alpha=1`;
      if (l.outAt !== undefined) src += `,fade=t=out:st=${l.outAt.toFixed(3)}:d=${(l.outSec ?? T.outSec).toFixed(3)}:alpha=1`;
      filters.push(`${src}[ly${i}]`);
      const pos = positionExprs(l);
      filters.push(`[${last}][ly${i}]overlay=x='${pos.x}':y='${pos.y}':shortest=1[o${i}]`);
      last = `o${i}`;
    }
    filters.push(`[${last}]format=yuv420p,trim=duration=${sec},setpts=PTS-STARTPTS[v]`);
    const audio = opts.audio ? ["-f", "lavfi", "-t", String(sec), "-i", "anullsrc=r=48000:cl=stereo"] : [];
    const out = join(dir, "scene.mp4");
    await run("ffmpeg", ["-v", "error", "-y", ...inputs, ...audio, "-filter_complex", filters.join(";"), "-map", "[v]", ...(opts.audio ? ["-map", `${n}:a`, "-c:a", "aac", "-b:a", "192k"] : []), "-c:v", "libx264", "-preset", "medium", "-crf", "18", "-pix_fmt", "yuv420p", "-r", String(fps), "-t", String(sec), "-movflags", "+faststart", out], { maxBuffer: 1 << 24 });
    const drawn = layers.filter((l) => l.img || (l.source === "footage" && opts.footage) || (l.source === "logo" && opts.logo)).length;
    return { clip: await readFile(out), record: { kind: scene.kind, sec, layers: drawn, words, ...("skipped" in f ? { textSkipped: f.skipped } : {}) } };
  });
}

// ---- joining graphics into live action ----

export interface GraphicsInsert { atSec: number; clip: Buffer; sec: number; transition: MotionTransition }
type Piece = { film: [number, number] } | { graphic: number };

/** xfade transition name for a planned transition (dissolve = a cross-fade; push = both frames slide). */
export const XFADE: Record<MotionTransition, string> = { dissolve: "fade", push: "slideleft", cut: "" };

/** The film cut into parts around the inserts, in order (pure, tested). Inserts at the same moment play in plan order. */
export function piecesFor(filmSec: number, inserts: Pick<GraphicsInsert, "atSec">[], minSec = 0.05): Piece[] {
  const order = inserts.map((g, i) => ({ at: Math.min(Math.max(0, g.atSec), filmSec), i })).sort((a, b) => a.at - b.at || a.i - b.i);
  const out: Piece[] = [];
  let cursor = 0;
  for (const { at, i } of order) {
    if (at - cursor > minSec) out.push({ film: [cursor, at] });
    out.push({ graphic: i });
    cursor = Math.max(cursor, at);
  }
  if (filmSec - cursor > minSec) out.push({ film: [cursor, filmSec] });
  return out;
}

async function probeFilm(file: string): Promise<{ width: number; height: number; duration: number; fps: number; audio: boolean }> {
  const { stdout } = await run("ffprobe", ["-v", "error", "-show_entries", "stream=codec_type,width,height,r_frame_rate:format=duration", "-of", "json", file]);
  const j = JSON.parse(stdout) as { streams: { codec_type: string; width?: number; height?: number; r_frame_rate?: string }[]; format: { duration: string } };
  const v = j.streams.find((s) => s.codec_type === "video")!;
  const [a, b] = (v.r_frame_rate ?? "24/1").split("/").map(Number);
  return { width: v.width!, height: v.height!, duration: Number(j.format.duration), fps: Math.round((a! / (b || 1)) * 1000) / 1000, audio: j.streams.some((s) => s.codec_type === "audio") };
}
export { probeFilm as probeMotionFilm };

/**
 * Sound under a graphics segment (TUNING, NOT MEASURED by ear). With the film's music bed (the composer's bed, on the
 * film's timeline): the bed carries on from the insert point (its own time atSec .. atSec + sec) at `bedDb`; the film's
 * own sound after the segment is untouched (the bed in it resumes at atSec: the out-transition's cross-fade covers the
 * step). Without a bed: the last `tailSec` of the film's sound before the insert, looped at `tailDb` (room tone / the
 * music under the shot), so a graphic never drops to silence. Film pieces keep their audio whole: no line is cut.
 */
export const GRAPHICS_SOUND = { bedDb: -4, tailSec: 1.5, tailDb: -8 } as const;

/**
 * The film with graphics segments inserted (each at a film time; the film after it moves later), joined by a
 * cross-dissolve, a push or a cut, in one ffmpeg pass. The segments must match the film (size, fps, audio layout:
 * renderScene with the film's values). A cross transition overlaps both sides by MOTION_TIMING.transitionSec. With
 * audio, each segment carries the music bed (opts.bed) or the film's own tail sound (GRAPHICS_SOUND), not silence.
 */
export async function insertGraphics(film: Buffer, inserts: GraphicsInsert[], opts: { bed?: Buffer } = {}): Promise<Buffer> {
  return (await insertGraphicsTimed(film, inserts, opts)).film;
}

/**
 * insertGraphics plus where each segment landed in the output (seconds, input order; a cross transition's overlap
 * counts as the segment's): the brand logo overlay leaves these ranges clean.
 */
export async function insertGraphicsTimed(film: Buffer, inserts: GraphicsInsert[], opts: { bed?: Buffer } = {}): Promise<{ film: Buffer; ranges: [number, number][] }> {
  if (!inserts.length) return { film, ranges: [] };
  return inTemp(async (dir) => {
    const f = join(dir, "film.mp4");
    await writeFile(f, film);
    const m = await probeFilm(f);
    const inputs = ["-i", f];
    for (let i = 0; i < inserts.length; i++) { const p = join(dir, `g${i}.mp4`); await writeFile(p, inserts[i]!.clip); inputs.push("-i", p); }
    const pieces = piecesFor(m.duration, inserts);
    const fparts = pieces.filter((p) => "film" in p).length;
    const norm = `fps=${m.fps},scale=${m.width}:${m.height},setsar=1,format=yuv420p,settb=AVTB`;
    const filters: string[] = [];
    // the sound under each segment: the bed carried on, else the film's tail before the insert (never silence)
    const at = (g: GraphicsInsert) => Math.min(Math.max(0, g.atSec), m.duration);
    const S = GRAPHICS_SOUND;
    const bedIdx = m.audio && opts.bed ? inserts.length + 1 : -1;
    if (bedIdx > 0) { const b = join(dir, "bed.audio"); await writeFile(b, opts.bed!); inputs.push("-stream_loop", "-1", "-i", b); }
    const tails = m.audio && bedIdx < 0 ? inserts.map((g, i) => (at(g) > 0.05 ? i : -1)).filter((i) => i >= 0) : [];
    const aparts = fparts + tails.length;
    if (fparts) filters.push(`[0:v]split=${fparts}${Array.from({ length: fparts }, (_, k) => `[fv${k}]`).join("")}`);
    if (m.audio && aparts) filters.push(`[0:a]asplit=${aparts}${Array.from({ length: aparts }, (_, k) => `[fa${k}]`).join("")}`);
    if (bedIdx > 0) filters.push(`[${bedIdx}:a]asplit=${inserts.length}${inserts.map((_, i) => `[bd${i}]`).join("")}`);
    const segAudio = (i: number, out: string) => {
      const g = inserts[i]!;
      const fmt = "aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo";
      if (bedIdx > 0) return `[bd${i}]atrim=start=${at(g).toFixed(4)}:end=${(at(g) + g.sec).toFixed(4)},asetpts=PTS-STARTPTS,${fmt},volume=${S.bedDb}dB,apad,atrim=end=${g.sec.toFixed(4)}[${out}]`;
      const t = tails.indexOf(i);
      if (t < 0) return `[${i + 1}:a]asetpts=PTS-STARTPTS,${fmt}[${out}]`; // at the very start: nothing before it
      const w = Math.min(S.tailSec, at(g));
      return `[fa${fparts + t}]atrim=start=${(at(g) - w).toFixed(4)}:end=${at(g).toFixed(4)},asetpts=PTS-STARTPTS,${fmt},volume=${S.tailDb}dB,aloop=loop=-1:size=${Math.max(1, Math.round(w * 48000))},atrim=end=${g.sec.toFixed(4)},asetpts=PTS-STARTPTS[${out}]`;
    };
    let k = 0;
    const labels: { v: string; a: string; sec: number; transition?: MotionTransition; graphic?: number }[] = [];
    pieces.forEach((p, i) => {
      if ("film" in p) {
        const [s, e] = p.film;
        filters.push(`[fv${k}]trim=start=${s.toFixed(4)}:end=${e.toFixed(4)},setpts=PTS-STARTPTS,${norm}[pv${i}]`);
        if (m.audio) filters.push(`[fa${k}]atrim=start=${s.toFixed(4)}:end=${e.toFixed(4)},asetpts=PTS-STARTPTS,aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo[pa${i}]`);
        k++;
        labels.push({ v: `pv${i}`, a: `pa${i}`, sec: e - s });
      } else {
        const g = inserts[p.graphic]!;
        filters.push(`[${p.graphic + 1}:v]setpts=PTS-STARTPTS,${norm}[pv${i}]`);
        if (m.audio) filters.push(segAudio(p.graphic, `pa${i}`));
        labels.push({ v: `pv${i}`, a: `pa${i}`, sec: g.sec, transition: g.transition, graphic: p.graphic });
      }
    });
    // chain the pieces: a cross transition (xfade / acrossfade) or a cut (concat) at each join
    let v = labels[0]!.v, a = labels[0]!.a, length = labels[0]!.sec;
    const ranges: [number, number][] = inserts.map(() => [0, 0]);
    const r3 = (x: number) => Math.round(x * 1000) / 1000;
    if (labels[0]!.graphic !== undefined) ranges[labels[0]!.graphic] = [0, r3(labels[0]!.sec)];
    for (let i = 1; i < labels.length; i++) {
      const cur = labels[i]!, prev = labels[i - 1]!;
      // a graphic's transition is used into it and out of it
      const t: MotionTransition = cur.transition ?? prev.transition ?? "dissolve";
      const d = t === "cut" ? 0 : Math.min(T.transitionSec, prev.sec / 2, cur.sec / 2);
      if (d > 0) {
        filters.push(`[${v}][${cur.v}]xfade=transition=${XFADE[t]}:duration=${d.toFixed(3)}:offset=${(length - d).toFixed(3)}[jv${i}]`);
        if (m.audio) filters.push(`[${a}][${cur.a}]acrossfade=d=${d.toFixed(3)}[ja${i}]`);
      } else {
        filters.push(`[${v}][${cur.v}]concat=n=2:v=1:a=0[jv${i}]`);
        if (m.audio) filters.push(`[${a}][${cur.a}]concat=n=2:v=0:a=1[ja${i}]`);
      }
      if (cur.graphic !== undefined) ranges[cur.graphic] = [r3(length - d), r3(length - d + cur.sec)];
      v = `jv${i}`; a = `ja${i}`; length += cur.sec - d;
    }
    const out = join(dir, "out.mp4");
    await run("ffmpeg", ["-v", "error", "-y", ...inputs, "-filter_complex", filters.join(";"), "-map", `[${v}]`, ...(m.audio ? ["-map", `[${a}]`, "-c:a", "aac", "-b:a", "192k"] : []), "-c:v", "libx264", "-preset", "medium", "-crf", "18", "-pix_fmt", "yuv420p", "-r", String(m.fps), "-movflags", "+faststart", out], { maxBuffer: 1 << 24 });
    return { film: await readFile(out), ranges };
  });
}
