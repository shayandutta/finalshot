import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);

/**
 * How much a finished clip moves, in TypeScript with ffmpeg only (no OpenCV; Shayan 2026-11-23, near-still clip check).
 *
 * Method (comparable to the Part 4a metric "mean OpenCV Farneback optical flow on 320 px-wide grey frames, px per frame
 * pair", modal/wan_motion.py flow_stats):
 * 1. ffmpeg decodes every frame at the clip's own rate, scaled to MOTION_WIDTH (320) px wide, 8-bit grey, raw.
 * 2. Each frame is smoothed with a 5x5 box blur (Farneback's polynomial fit smooths too; the blur keeps sub-pixel
 *    gradients stable on compressed video).
 * 3. Per consecutive frame pair, a Lucas-Kanade estimate per BLOCK x BLOCK block: least squares on the image gradients
 *    (Ix, Iy) and the time difference It gives the block's (u, v) in px/frame. Textureless blocks (smallest eigenvalue
 *    of the structure tensor below MIN_EIGEN) count as 0 motion, as flat areas do in Farneback's dense mean.
 * 4. The pair's value = mean |(u, v)| over all blocks; the clip's value = mean over all pairs (and p90).
 * Single scale: accurate for the small motions this check is about (< ~1.5 px/frame), it UNDER-reads big motions
 * (they still read far above the threshold).
 * Calibration ($0, measured 2026-11-23 on the 6 Part 4a clips in out/wan-motion/raw/, 49 frames each; Farneback values
 * from out/wan-motion/results.json): this method / Farneback =
 *   desert-s2 a 0.038 / 0.049, b 0.037 / 0.048, d 0.031 / 0.034; reader-lavender a 0.124 / 0.120, b 0.133 / 0.111;
 *   umbrella-birch a 0.448 / 0.520. Same order, ratio 0.78-1.2, no scale factor applied; ~0.5 s per clip on this Mac.
 */
export const MOTION_WIDTH = 320;
const BLOCK = 8;
const MIN_EIGEN = 40; // structure-tensor floor per block (sum over the block of grey-level gradients squared)

/** NEAR_STILL_FLOW_PX: below this mean flow (px/frame at 320 px wide) a clip counts as near-still (Shayan 2026-11-23;
 * recalibrate later). 4a: Desert s2 0.034-0.049 (reads frozen), Reader lavender 0.111-0.12, Umbrella birch 0.52. */
export const NEAR_STILL_FLOW_PX = 0.06;

export interface MotionStats {
  /** mean flow, px per frame pair at MOTION_WIDTH px wide */
  flowMean: number;
  flowP90: number;
  pairs: number;
  width: number;
  height: number;
  method: "lk-block-320";
}

/** Decode a clip into grey frames MOTION_WIDTH wide (raw bytes, one Uint8Array per frame). */
export async function greyFrames(video: Buffer, maxFrames = 241): Promise<{ frames: Uint8Array[]; width: number; height: number }> {
  const dir = await mkdtemp(join(tmpdir(), "frameloop-motion-"));
  try {
    const input = join(dir, "in.mp4");
    await writeFile(input, video);
    const { stdout: probe } = await run("ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height", "-of", "csv=p=0", input]);
    const [w0, h0] = probe.trim().split(",").map(Number);
    if (!w0 || !h0) throw new Error(`could not read video size (${probe.trim()})`);
    const width = MOTION_WIDTH;
    const height = Math.max(2, Math.round((MOTION_WIDTH * h0) / w0 / 2) * 2);
    const { stdout } = await run("ffmpeg", ["-hide_banner", "-loglevel", "error", "-i", input, "-frames:v", String(maxFrames), "-vf", `scale=${width}:${height}:flags=area,format=gray`, "-f", "rawvideo", "pipe:1"], { encoding: "buffer", maxBuffer: width * height * (maxFrames + 1) + 1024 });
    const buf = stdout as unknown as Buffer;
    const size = width * height;
    const frames: Uint8Array[] = [];
    for (let o = 0; o + size <= buf.length; o += size) frames.push(new Uint8Array(buf.buffer, buf.byteOffset + o, size));
    return { frames, width, height };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** 5x5 box blur (separable, edges clamped) into floats. */
export function blur(src: Uint8Array | Float32Array, w: number, h: number): Float32Array {
  const tmp = new Float32Array(w * h), out = new Float32Array(w * h);
  const r = 2, n = 2 * r + 1;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let s = 0;
      for (let k = -r; k <= r; k++) s += src[y * w + Math.min(w - 1, Math.max(0, x + k))]!;
      tmp[y * w + x] = s / n;
    }
  }
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let s = 0;
      for (let k = -r; k <= r; k++) s += tmp[Math.min(h - 1, Math.max(0, y + k)) * w + x]!;
      out[y * w + x] = s / n;
    }
  }
  return out;
}

/** Pure: mean block Lucas-Kanade flow magnitude between two blurred grey frames (px/frame). */
export function pairFlow(a: Float32Array, b: Float32Array, w: number, h: number): number {
  let total = 0, blocks = 0;
  for (let by = 1; by + BLOCK < h - 1; by += BLOCK) {
    for (let bx = 1; bx + BLOCK < w - 1; bx += BLOCK) {
      let sxx = 0, syy = 0, sxy = 0, sxt = 0, syt = 0;
      for (let y = by; y < by + BLOCK; y++) {
        for (let x = bx; x < bx + BLOCK; x++) {
          const i = y * w + x;
          // gradients of the mean of both frames (symmetric), time difference b - a
          const ix = (a[i + 1]! - a[i - 1]! + b[i + 1]! - b[i - 1]!) / 4;
          const iy = (a[i + w]! - a[i - w]! + b[i + w]! - b[i - w]!) / 4;
          const it = b[i]! - a[i]!;
          sxx += ix * ix; syy += iy * iy; sxy += ix * iy; sxt += ix * it; syt += iy * it;
        }
      }
      blocks++;
      const tr = sxx + syy, det = sxx * syy - sxy * sxy;
      const minEig = tr / 2 - Math.sqrt(Math.max(0, (tr * tr) / 4 - det));
      if (minEig < MIN_EIGEN || det <= 1e-6) continue; // flat or edge-only block: no reliable motion, counts as 0
      const u = (-syy * sxt + sxy * syt) / det;
      const v = (sxy * sxt - sxx * syt) / det;
      total += Math.min(8, Math.hypot(u, v)); // single-scale LK is only valid for small shifts: cap outliers
    }
  }
  return blocks ? total / blocks : 0;
}

/** Pure: the clip's motion from its grey frames. */
export function motionOfFrames(frames: Uint8Array[], width: number, height: number): MotionStats {
  const vals: number[] = [];
  let prev: Float32Array | null = null;
  for (const f of frames) {
    const cur = blur(f, width, height);
    if (prev) vals.push(pairFlow(prev, cur, width, height));
    prev = cur;
  }
  const sorted = [...vals].sort((x, y) => x - y);
  const mean = vals.length ? vals.reduce((s, v) => s + v, 0) / vals.length : 0;
  const p90 = sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(0.9 * sorted.length))]! : 0;
  const r3 = (x: number) => Math.round(x * 1000) / 1000;
  return { flowMean: r3(mean), flowP90: r3(p90), pairs: vals.length, width, height, method: "lk-block-320" };
}

/** A finished clip's motion (free: ffmpeg + CPU, ~1 s for a 5 s clip, NOT MEASURED on a loaded Mac). */
export async function clipMotion(video: Buffer): Promise<MotionStats> {
  const { frames, width, height } = await greyFrames(video);
  return motionOfFrames(frames, width, height);
}
