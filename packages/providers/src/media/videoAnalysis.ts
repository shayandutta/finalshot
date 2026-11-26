import { execFile } from "node:child_process";
import type { ReferenceVideoAnalysis, RefVideoShot } from "@frameloop/shared";

/**
 * Reference video analyzer (A2.5 item 3), mostly free and local:
 *   ffmpeg scene detection -> shots with durations; first / middle / last frame per shot;
 *   camera move from frame-to-frame motion on tiny greyscale frames; palette from the middle frames.
 * What each shot shows (size, subject, action, light) and the overall look come from a vision model
 * through `describe` (several shots per call to save quota). Only structure, style and motion are
 * kept: never people's likeness, logos, brand names or on-screen text (the describe prompt says so).
 */

const run = (cmd: string, args: string[], maxBuffer = 256 << 20) =>
  new Promise<{ stdout: Buffer; stderr: string }>((resolve, reject) =>
    execFile(cmd, args, { encoding: "buffer", maxBuffer }, (err, stdout, stderr) => (err ? reject(new Error(`${cmd} failed: ${String(stderr).slice(-300)}`)) : resolve({ stdout: stdout as Buffer, stderr: String(stderr) }))));

/** A scene change above this ffmpeg scdet score is a cut (0-100; 10 found 7-15 cuts on the gallery videos). */
export const SCENE_THRESHOLD = 10;
/** Shots shorter than this are merged into the one before (flashes, dissolves). */
export const MIN_SHOT_SEC = 0.4;

export interface AnalyzeOptions {
  /** describe shots from their frames (vision model); omitted = structure and motion only */
  describe?: (batch: { index: number; frames: Buffer[] }[]) => Promise<{ index: number; size: RefVideoShot["size"]; subject: string; action: string; light: string }[]>;
  /** the film's overall look from a few middle frames (vision model) */
  look?: (frames: Buffer[]) => Promise<{ palette: string; light: string; lens: string }>;
  /** shots per describe call */
  batch?: number;
}

export async function probe(file: string): Promise<{ durationSec: number; width: number; height: number; fps: number }> {
  const { stdout } = await run("ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height,r_frame_rate:format=duration", "-of", "json", file]);
  const j = JSON.parse(stdout.toString()) as { streams: { width: number; height: number; r_frame_rate: string }[]; format: { duration: string } };
  const [n, d] = (j.streams[0]?.r_frame_rate ?? "25/1").split("/").map(Number);
  // an audio-only file (a voice recording) has no video stream: its length still counts (width / height 0)
  return { durationSec: Number(j.format.duration), width: j.streams[0]?.width ?? 0, height: j.streams[0]?.height ?? 0, fps: d ? n! / d : 25 };
}

/** Cut times (s) from ffmpeg's scene detector. */
export async function sceneCuts(file: string, threshold = SCENE_THRESHOLD): Promise<number[]> {
  const { stdout } = await run("ffmpeg", ["-hide_banner", "-i", file, "-vf", `scdet=threshold=${threshold}:sc_pass=1,metadata=print:file=-`, "-an", "-f", "null", "-"]);
  return [...stdout.toString().matchAll(/lavfi\.scd\.time=([\d.]+)/g)].map((m) => Number(m[1]));
}

/** Shot boundaries from cuts: [start, end) pairs, tiny shots merged into the previous one. */
export function shotsFromCuts(cuts: number[], durationSec: number): { start: number; end: number }[] {
  const edges = [0, ...cuts.filter((t) => t > 0 && t < durationSec), durationSec];
  const shots: { start: number; end: number }[] = [];
  for (let i = 0; i < edges.length - 1; i++) {
    const start = edges[i]!, end = edges[i + 1]!;
    if (shots.length && end - start < MIN_SHOT_SEC) shots[shots.length - 1]!.end = end;
    else shots.push({ start, end });
  }
  return shots;
}

/** A motion-compensated difference above this (0-255 grey levels, 64x36 at 2 fps) is a new scene. */
export const SOFT_CUT_DIFF = 50;
/** Only shots longer than this are searched for soft cuts (morphs, dissolves, whip transitions). */
export const SOFT_CUT_MIN_SHOT = 4;

/**
 * Soft cuts inside a long shot: scdet misses morphs and dissolves (Whacky ideas: six scenes in one
 * 17 s "shot"). Frames 0.5 s apart are compared after the best pan/zoom alignment, so a camera
 * move scores low and a new scene scores high; local peaks >= SOFT_CUT_DIFF at least 1.5 s apart
 * (and 1.5 s from the shot's edges) become cuts. Measured 2026-11-21: new scenes 53-79, moves 5-45.
 */
export async function softCuts(file: string, start: number, end: number): Promise<number[]> {
  if (end - start < SOFT_CUT_MIN_SHOT) return [];
  const { stdout } = await run("ffmpeg", ["-hide_banner", "-loglevel", "error", "-ss", start.toFixed(3), "-t", (end - start).toFixed(3), "-i", file, "-vf", `fps=2,scale=${GW}:${GH},format=gray`, "-f", "rawvideo", "pipe:1"]);
  const fr: Uint8Array[] = [];
  for (let o = 0; o + GW * GH <= stdout.length; o += GW * GH) fr.push(new Uint8Array(stdout.subarray(o, o + GW * GH)));
  const score: number[] = [0];
  for (let i = 1; i < fr.length; i++) {
    let best = Infinity;
    for (const s of [0.96, 1, 1.04]) for (let y = -4; y <= 4; y += 2) for (let x = -6; x <= 6; x += 2) best = Math.min(best, diff(fr[i - 1]!, fr[i]!, x, y, s));
    score.push(best);
  }
  const cuts: number[] = [];
  for (let i = 1; i < score.length; i++) {
    const t = start + i / 2;
    const peak = score[i]! >= SOFT_CUT_DIFF && score[i]! >= (score[i - 1] ?? 0) && score[i]! >= (score[i + 1] ?? 0);
    if (peak && t - start >= 1.5 && end - t >= 1.5 && (!cuts.length || t - cuts[cuts.length - 1]! >= 1.5)) cuts.push(t);
  }
  return cuts;
}

/** One frame at time t as JPEG (512 px wide). */
export async function frameAt(file: string, t: number): Promise<Buffer> {
  const { stdout } = await run("ffmpeg", ["-hide_banner", "-loglevel", "error", "-ss", t.toFixed(3), "-i", file, "-frames:v", "1", "-vf", "scale=512:-2", "-f", "image2", "-c:v", "mjpeg", "-q:v", "4", "pipe:1"]);
  return stdout;
}

const GW = 64, GH = 36;

/** Tiny greyscale frames of one shot (8 per second at most 24), for motion estimation. */
async function greyFrames(file: string, start: number, end: number): Promise<Uint8Array[]> {
  const dur = Math.max(0.2, end - start);
  const fps = Math.min(8, 24 / dur);
  const { stdout } = await run("ffmpeg", ["-hide_banner", "-loglevel", "error", "-ss", start.toFixed(3), "-t", dur.toFixed(3), "-i", file, "-vf", `fps=${fps.toFixed(3)},scale=${GW}:${GH},format=gray`, "-f", "rawvideo", "pipe:1"]);
  const out: Uint8Array[] = [];
  for (let o = 0; o + GW * GH <= stdout.length; o += GW * GH) out.push(new Uint8Array(stdout.subarray(o, o + GW * GH)));
  return out;
}

/** Mean absolute difference of b against a shifted by (dx, dy) and scaled by s around the centre. */
function diff(a: Uint8Array, b: Uint8Array, dx: number, dy: number, s: number): number {
  let sum = 0, n = 0;
  const cx = GW / 2, cy = GH / 2;
  for (let y = 4; y < GH - 4; y++) {
    for (let x = 4; x < GW - 4; x++) {
      const ax = Math.round(cx + (x - cx) / s - dx), ay = Math.round(cy + (y - cy) / s - dy);
      if (ax < 0 || ay < 0 || ax >= GW || ay >= GH) continue;
      sum += Math.abs(a[ay * GW + ax]! - b[y * GW + x]!);
      n++;
    }
  }
  return n ? sum / n : 255;
}

/**
 * Camera move of one shot from the global motion between its frames: translation (pan / tilt),
 * scale (dolly in / out), and how jittery it is (handheld). Coarse but free.
 */
export function cameraMoveOf(frames: Uint8Array[]): { move: RefVideoShot["cameraMove"]; dx: number; dy: number; zoom: number; jitter: number } {
  let dx = 0, dy = 0, logZoom = 0;
  const steps: { dx: number; dy: number }[] = [];
  for (let i = 1; i < frames.length; i++) {
    let best = { d: Infinity, x: 0, y: 0, s: 1 };
    for (const s of [0.96, 0.98, 1, 1.02, 1.04]) for (let y = -4; y <= 4; y++) for (let x = -6; x <= 6; x++) {
      const d = diff(frames[i - 1]!, frames[i]!, x, y, s);
      if (d < best.d) best = { d, x, y, s };
    }
    dx += best.x; dy += best.y; logZoom += Math.log(best.s);
    steps.push({ dx: best.x, dy: best.y });
  }
  const zoom = Math.exp(logZoom);
  // jitter: how much the per-step motion changes direction (a steady pan has none)
  const jitter = steps.length > 2 ? steps.slice(1).reduce((t, s, i) => t + Math.abs(s.dx - steps[i]!.dx) + Math.abs(s.dy - steps[i]!.dy), 0) / (steps.length - 1) : 0;
  const pan = Math.abs(dx) / GW, tilt = Math.abs(dy) / GH;
  let move: RefVideoShot["cameraMove"] = "static";
  if (zoom > 1.08) move = "dolly_in";
  else if (zoom < 0.93) move = "dolly_out";
  else if (pan > 0.12 && pan >= tilt) move = "pan";
  else if (tilt > 0.12) move = "tilt";
  if (jitter > 1.5 && move === "static") move = "handheld";
  return { move, dx: Math.round((dx / GW) * 100) / 100, dy: Math.round((dy / GH) * 100) / 100, zoom: Math.round(zoom * 100) / 100, jitter: Math.round(jitter * 100) / 100 };
}

/** Up to 6 dominant colours (hex) of a set of frames. */
export async function palette(frames: Buffer[]): Promise<string[]> {
  if (!frames.length) return [];
  const { mkdtemp, writeFile, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const dir = await mkdtemp(join(tmpdir(), "refpal-"));
  try {
    await Promise.all(frames.map((f, i) => writeFile(join(dir, `f${String(i).padStart(3, "0")}.jpg`), f)));
    const { stdout } = await run("ffmpeg", ["-hide_banner", "-loglevel", "error", "-framerate", "1", "-i", join(dir, "f%03d.jpg"), "-vf", "scale=96:-2,palettegen=max_colors=8:reserve_transparent=0:stats_mode=full", "-f", "rawvideo", "-pix_fmt", "rgb24", "pipe:1"]);
    const hex = new Set<string>();
    for (let o = 0; o + 3 <= stdout.length && hex.size < 6; o += 3) {
      const [r, g, b] = [stdout[o]!, stdout[o + 1]!, stdout[o + 2]!];
      if (r + g + b === 0 && hex.size) continue; // unused palette slots are black
      hex.add(`#${[r, g, b].map((v) => v.toString(16).padStart(2, "0")).join("")}`);
    }
    return [...hex];
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

export interface AnalyzedVideo { analysis: ReferenceVideoAnalysis; frames: { index: number; first: Buffer; middle: Buffer; last: Buffer }[] }

/** The whole analysis. Frames are returned so the caller can store the thumbnails. */
export async function analyzeReferenceVideo(file: string, opts: AnalyzeOptions = {}): Promise<AnalyzedVideo> {
  const meta = await probe(file);
  const hard = shotsFromCuts(await sceneCuts(file), meta.durationSec);
  const soft = (await Promise.all(hard.map((b) => softCuts(file, b.start, b.end)))).flat();
  const bounds = shotsFromCuts([...hard.slice(1).map((b) => b.start), ...soft].sort((a, b) => a - b), meta.durationSec);
  const frames: AnalyzedVideo["frames"] = [];
  const shots: RefVideoShot[] = [];
  for (const [index, b] of bounds.entries()) {
    const pad = Math.min(0.08, (b.end - b.start) / 4);
    const [first, middle, last] = await Promise.all([frameAt(file, b.start + pad), frameAt(file, (b.start + b.end) / 2), frameAt(file, b.end - pad)]);
    frames.push({ index, first, middle, last });
    const motion = cameraMoveOf(await greyFrames(file, b.start, b.end));
    shots.push({ index, start: Math.round(b.start * 100) / 100, end: Math.round(b.end * 100) / 100, durationSec: Math.round((b.end - b.start) * 100) / 100, cameraMove: motion.move, motion: { dx: motion.dx, dy: motion.dy, zoom: motion.zoom, jitter: motion.jitter } });
  }
  // vision descriptions, several shots per call (first + last frame each)
  if (opts.describe) {
    const size = opts.batch ?? 6;
    for (let i = 0; i < frames.length; i += size) {
      const batch = frames.slice(i, i + size).map((f) => ({ index: f.index, frames: [f.first, f.last] }));
      const described = await opts.describe(batch).catch(() => []);
      for (const d of described) {
        const s = shots.find((x) => x.index === d.index);
        if (s) Object.assign(s, { size: d.size, subject: d.subject, action: d.action, light: d.light });
      }
    }
  }
  const middles = frames.map((f) => f.middle);
  const look = opts.look ? await opts.look(middles.filter((_, i) => i % Math.max(1, Math.ceil(middles.length / 6)) === 0)).catch(() => undefined) : undefined;
  const lengths = shots.map((s) => s.durationSec);
  const mean = lengths.reduce((a, b) => a + b, 0) / Math.max(1, lengths.length);
  return {
    frames,
    analysis: {
      version: 1,
      durationSec: Math.round(meta.durationSec * 100) / 100, width: meta.width, height: meta.height,
      shots,
      // pacing curve: each shot's length relative to the mean (1 = average; < 1 = faster cutting)
      pacing: lengths.map((l) => Math.round((l / (mean || 1)) * 100) / 100),
      palette: await palette(middles),
      ...(look ? { look } : {}),
    },
  };
}
