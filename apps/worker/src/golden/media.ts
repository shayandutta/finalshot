import { execFile } from "node:child_process";
import { promisify } from "node:util";

const run = promisify(execFile);

/**
 * Composition similarity (0..1): SSIM of two images at 32x32 grayscale with a slight blur, so it
 * compares layout (where the subject, horizon and big shapes are), not texture or noise.
 * ~1 = the same picture re-rendered.
 */
export async function imageSsim(a: string, b: string): Promise<number> {
  const f = "scale=32:32,gblur=sigma=1,format=gray";
  const { stderr } = await run("ffmpeg", [
    "-hide_banner", "-i", a, "-i", b, "-lavfi",
    `[0:v]${f}[a];[1:v]${f}[b];[a][b]ssim`, "-frames:v", "1", "-f", "null", "-",
  ], { maxBuffer: 1 << 20 });
  const m = /All:([\d.]+)/.exec(stderr);
  return m ? Number(m[1]) : 0;
}

export async function probe(file: string): Promise<{ width: number; height: number; duration: number; fps: number }> {
  const { stdout } = await run("ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height,r_frame_rate:format=duration", "-of", "json", file]);
  const j = JSON.parse(stdout) as { streams?: { width?: number; height?: number; r_frame_rate?: string }[]; format?: { duration?: string } };
  const s = j.streams?.[0] ?? {};
  const [n, d] = (s.r_frame_rate ?? "0/1").split("/").map(Number);
  return { width: s.width ?? 0, height: s.height ?? 0, duration: Number(j.format?.duration ?? 0), fps: d ? Math.round((n! / d) * 100) / 100 : 0 };
}

/** 6 evenly spaced frames of a clip in one row (ROADMAP §3: 6 frames per shot). */
export async function clipSheet(video: string, out: string): Promise<void> {
  const { duration } = await probe(video);
  const fps = Math.max(0.01, 6 / Math.max(0.1, duration));
  await run("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", "-i", video, "-vf", `fps=${fps.toFixed(4)},scale=320:-2,tile=6x1:padding=4:color=black`, "-frames:v", "1", out]);
}

/** All keyframes side by side at the same height. */
export async function strip(images: string[], out: string, height = 300): Promise<void> {
  if (!images.length) return;
  const inputs = images.flatMap((f) => ["-i", f]);
  const scaled = images.map((_, i) => `[${i}:v]scale=-2:${height},pad=iw+8:ih:0:0:black[s${i}]`).join(";");
  const stack = images.length === 1 ? `[s0]copy` : `${images.map((_, i) => `[s${i}]`).join("")}hstack=${images.length}`;
  await run("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", ...inputs, "-filter_complex", `${scaled};${stack}`, "-frames:v", "1", out]);
}
