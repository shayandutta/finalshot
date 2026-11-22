import { existsSync } from "node:fs";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);

/** Video length in seconds, from ffprobe. */
export async function probeDuration(file: string): Promise<number> {
  const { stdout } = await run("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", file]);
  const seconds = Number(stdout.trim());
  if (!Number.isFinite(seconds) || seconds <= 0) throw new Error(`could not read video duration (${stdout.trim()})`);
  return seconds;
}

/** Width, height, duration and whether there is an audio track (for costs and assembly). */
export async function probeVideo(video: Buffer): Promise<{ width: number; height: number; duration: number; audio: boolean }> {
  const dir = await mkdtemp(join(tmpdir(), "frameloop-probe-"));
  try {
    const f = join(dir, "v.mp4");
    await writeFile(f, video);
    const { stdout } = await run("ffprobe", ["-v", "error", "-show_entries", "stream=codec_type,width,height:format=duration", "-of", "json", f]);
    const j = JSON.parse(stdout) as { streams?: { codec_type?: string; width?: number; height?: number }[]; format?: { duration?: string } };
    const v = j.streams?.find((s) => s.codec_type === "video");
    return { width: v?.width ?? 0, height: v?.height ?? 0, duration: Number(j.format?.duration ?? 0), audio: !!j.streams?.some((s) => s.codec_type === "audio") };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** The last instant a frame is asked for: this far before the clip's end (a seek AT the end gives no frame). */
export const END_MARGIN_SEC = 0.1;

/**
 * Pure: the timestamps (seconds) for frames at the given fractions of a clip. Fractions are clamped to 0..1; the end
 * is pulled back by END_MARGIN_SEC (never below 0), so 1 means "the last frame". A clip shorter than the margin gives
 * every frame at 0 (the same first frame N times: still N frames, in order).
 */
export function frameTimes(duration: number, fractions: number[]): number[] {
  if (!Number.isFinite(duration) || duration <= 0) throw new Error(`could not sample frames: bad duration ${duration}`);
  const last = Math.max(0, duration - END_MARGIN_SEC);
  return fractions.map((f) => Math.round(Math.min(last, Math.max(0, Math.min(1, f)) * duration) * 1000) / 1000);
}

/**
 * Grab PNG frames at the given fractions of the video (SPEC §6.3: 25% and 75%; the clip check: 0/25/50/75/100%).
 * Works in a temp folder that is always cleaned up.
 */
export async function extractFrames(video: Buffer, fractions: number[]): Promise<Buffer[]> {
  const dir = await mkdtemp(join(tmpdir(), "frameloop-frames-"));
  try {
    const input = join(dir, "in.mp4");
    await writeFile(input, video);
    const duration = await probeDuration(input);
    const times = frameTimes(duration, fractions);
    const frames: Buffer[] = [];
    for (const [i, t] of times.entries()) {
      const out = join(dir, `f${i}.png`);
      // -ss before -i seeks fast; one frame out. Near the end of a short clip the seek can land
      // past the last frame (no output), so step back until a frame comes out.
      let at = t;
      for (let tries = 0; ; tries++) {
        await run("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", "-ss", Math.max(0, at).toFixed(3), "-i", input, "-frames:v", "1", out]);
        if (existsSync(out)) break;
        if (tries >= 5 || at <= 0) throw new Error(`no frame at ${t.toFixed(2)}s of a ${duration.toFixed(2)}s video`);
        at -= Math.max(0.05, duration * 0.05);
      }
      frames.push(await readFile(out));
    }
    return frames;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/**
 * One PNG frame of a clip: by source frame index (0-based, at the clip's own frame rate), or its very last
 * decoded frame ("last": every frame is written over one file, so the last one stays). PHASE 4: the frame
 * a continuing shot's keyframe starts from.
 */
export async function clipFrameAt(video: Buffer, frame: number | "last"): Promise<Buffer> {
  const dir = await mkdtemp(join(tmpdir(), "frameloop-frame-"));
  try {
    const input = join(dir, "in.mp4"), out = join(dir, "f.png");
    await writeFile(input, video);
    const args = frame === "last"
      ? ["-i", input, "-update", "1", "-fps_mode", "passthrough", out]
      : ["-i", input, "-vf", `select=eq(n\\,${Math.max(0, Math.floor(frame))})`, "-frames:v", "1", "-fps_mode", "vfr", out];
    await run("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", ...args], { maxBuffer: 64 * 1024 * 1024 });
    if (!existsSync(out)) throw new Error(`no frame ${frame} in the clip`);
    return await readFile(out);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/**
 * How closely the clip follows its keyframe (QUICKSTART_MASTERPLAN §5.7 programmatic checks):
 * SSIM (0..1) of the clip's first frame and of its last frame against the keyframe, at the clip's
 * size. An image-to-video clip should START on its keyframe (first ~1); the last frame tells how
 * far it wandered (motion lowers it naturally, a different scene lowers it a lot).
 */
export async function keyframeSimilarity(video: Buffer, keyframe: Buffer): Promise<{ first: number; last: number }> {
  const dir = await mkdtemp(join(tmpdir(), "frameloop-ssim-"));
  try {
    const v = join(dir, "v.mp4"), k = join(dir, "k.png");
    await writeFile(v, video);
    await writeFile(k, keyframe);
    const ssim = async (selector: string) => {
      const { stderr } = await run("ffmpeg", [
        "-hide_banner", "-i", v, "-i", k, "-lavfi",
        `[0:v]${selector},scale=256:256,format=gray[a];[1:v]scale=256:256,format=gray[b];[a][b]ssim`, "-frames:v", "1", "-f", "null", "-",
      ], { maxBuffer: 1 << 20 });
      const m = /All:([\d.]+)/.exec(stderr);
      return m ? Number(m[1]) : 0;
    };
    return { first: await ssim("select=eq(n\\,0)"), last: await ssim("reverse") };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/**
 * Composition similarity (0..1, ROADMAP R3): SSIM at 32x32 grayscale with a slight blur, so it
 * compares layout (where the subject, horizon and big shapes are), not texture. Calibrated on
 * golden fixtures: Mountain Wanderer's three near-identical keyframes 0.98-0.99, The Paratha's
 * three distinct shots of one room 0.58-0.76.
 */
export const DUPLICATE_COMPOSITION = 0.9;
export async function compositionSimilarity(a: Buffer, b: Buffer): Promise<number> {
  const dir = await mkdtemp(join(tmpdir(), "frameloop-comp-"));
  try {
    const fa = join(dir, "a.png"), fb = join(dir, "b.png");
    await writeFile(fa, a);
    await writeFile(fb, b);
    const f = "scale=32:32,gblur=sigma=1,format=gray";
    const { stderr } = await run("ffmpeg", ["-hide_banner", "-i", fa, "-i", fb, "-lavfi", `[0:v]${f}[a];[1:v]${f}[b];[a][b]ssim`, "-frames:v", "1", "-f", "null", "-"], { maxBuffer: 1 << 20 });
    const m = /All:([\d.]+)/.exec(stderr);
    return m ? Number(m[1]) : 0;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
