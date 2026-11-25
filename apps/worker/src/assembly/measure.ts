import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { promisify } from "node:util";
import { LAST_FRAME_DRIFT } from "@frameloop/shared";
import { driftFrames, frameMotion, type ClipMeasure } from "./edl";
import { labStats, type LabStats } from "./look";

const run = promisify(execFile);
const BIG = 256 * 1024 * 1024;

/** Measuring size for motion (§2: 64x36) and for colour stats. */
export const MOTION_SIZE = { width: 64, height: 36 } as const;

async function withFiles<T>(files: Record<string, Buffer>, fn: (paths: Record<string, string>) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(join(tmpdir(), "frameloop-edit-"));
  try {
    const paths: Record<string, string> = {};
    for (const [name, bytes] of Object.entries(files)) {
      paths[name] = join(dir, name);
      await writeFile(paths[name], bytes);
    }
    paths.dir = dir;
    return await fn(paths);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** The clip's own frame rate and frame count (ffprobe). */
export async function clipFps(file: string): Promise<number> {
  const { stdout } = await run("ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=r_frame_rate", "-of", "csv=p=0", file]);
  const [n = 24, d = 1] = stdout.trim().split("/").map(Number);
  return d ? n / d : 24;
}

/** Every frame of the clip as 64x36 luma, at the clip's own frame rate. */
export async function grayFrames(file: string): Promise<Uint8Array[]> {
  const { width, height } = MOTION_SIZE;
  const { stdout } = await run("ffmpeg", ["-hide_banner", "-loglevel", "error", "-i", file, "-vf", `scale=${width}:${height},format=gray`, "-f", "rawvideo", "-"], { encoding: "buffer", maxBuffer: BIG });
  const size = width * height;
  const out: Uint8Array[] = [];
  for (let i = 0; i + size <= stdout.length; i += size) out.push(new Uint8Array(stdout.subarray(i, i + size)));
  return out;
}

/** Parse an ffmpeg ssim stats file: one "n:1 Y:... All:0.93 (...)" line per frame. */
export function parseSsimStats(text: string): number[] {
  return text.split("\n").map((l) => /All:([\d.]+)/.exec(l)).filter((m): m is RegExpExecArray => !!m).map((m) => Number(m[1]));
}

/**
 * SSIM of every frame of the clip to the keyframe, at 256x256 gray (as keyframeSimilarity, whose
 * first/last values the clip check is calibrated on).
 */
export async function frameSsim(file: string, keyframe: string, statsFile: string): Promise<number[]> {
  const g = "scale=256:256,format=gray";
  // the stats file is named relative to ffmpeg's working directory: a Windows path (C:\...) does not survive the
  // filter graph's two escaping levels (the editor tests failed on Windows with "Error parsing filterchain")
  await run("ffmpeg", ["-hide_banner", "-loglevel", "error", "-i", resolve(file), "-loop", "1", "-i", resolve(keyframe),
    "-lavfi", `[0:v]${g}[a];[1:v]${g}[b];[a][b]ssim=stats_file=${basename(statsFile).replace(/[\\:',;[\]]/g, "\\$&")}:shortest=1`, "-f", "null", "-"], { maxBuffer: BIG, cwd: dirname(resolve(statsFile)) });
  return parseSsimStats(await readFile(statsFile, "utf8"));
}

/**
 * Measure one clip for the editor (§2): per-frame motion, SSIM to its keyframe and drift flags.
 * `clipFlaggedDrift` = the clip check flagged this clip as drifting (its last frame < LAST_FRAME_DRIFT).
 */
export async function measureClip(clip: Buffer, keyframe: Buffer, clipFlaggedDrift = false): Promise<ClipMeasure> {
  return withFiles({ "c.mp4": clip, "k.png": keyframe }, async (p) => {
    const [fps, gray, ssim] = await Promise.all([clipFps(p["c.mp4"]!), grayFrames(p["c.mp4"]!), frameSsim(p["c.mp4"]!, p["k.png"]!, join(p.dir!, "ssim.log"))]);
    const n = Math.min(gray.length, ssim.length);
    const s = ssim.slice(0, n);
    return { fps, motion: frameMotion(gray.slice(0, n)), ssim: s, drift: driftFrames(s, clipFlaggedDrift, LAST_FRAME_DRIFT) };
  });
}

/** Lab mean/spread of a clip's window (2 frames per second at 64x36), for the colour match (§4.2). */
export async function windowLabStats(clip: Buffer, inSec: number, outSec: number): Promise<LabStats> {
  return withFiles({ "c.mp4": clip }, async (p) => {
    const { width, height } = MOTION_SIZE;
    const { stdout } = await run("ffmpeg", ["-hide_banner", "-loglevel", "error", "-ss", inSec.toFixed(3), "-t", Math.max(0.1, outSec - inSec).toFixed(3), "-i", p["c.mp4"]!,
      "-vf", `fps=2,scale=${width}:${height},format=rgb24`, "-f", "rawvideo", "-"], { encoding: "buffer", maxBuffer: BIG });
    return labStats(stdout);
  });
}

/** PNG frames of a film at the given frame indices (cutFrameIndices), in order. */
export async function filmFramesAt(film: Buffer, indices: number[]): Promise<Buffer[]> {
  return withFiles({ "f.mp4": film }, async (p) => {
    const out: Buffer[] = [];
    for (const [k, n] of indices.entries()) {
      const png = join(p.dir!, `f${k}.png`);
      await run("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", "-i", p["f.mp4"]!, "-vf", `select=eq(n\\,${n})`, "-frames:v", "1", "-fps_mode", "vfr", png]);
      out.push(await readFile(png));
    }
    return out;
  });
}
