/**
 * Gap #13 (docs/ADS_GAP_ANALYSIS.md): output formats after the edit.
 *  - fps: the editor cuts at FILM_FPS (24: every timing in the EDL is in 24 fps frames); a film asked for at 25 or 30 fps
 *    is conformed here by frame repetition (ffmpeg `fps`: same duration, audio untouched, so sync is kept). 24 -> the
 *    film is returned untouched (same Buffer). Frame repetition adds a cadence judder on pans: NOT MEASURED by eye.
 *  - aspect: nothing to do here; the editor's scale-to-cover + centre crop already cuts a 16:9 render to 4:3 or 2.39:1
 *    (packages/shared agent.ts filmSizeFor / centreCropOf).
 */
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import type { FilmFps } from "@frameloop/shared";

const run = promisify(execFile);

/** The ffmpeg arguments that conform `input` to `fps` into `output` (pure, tested). */
export function conformArgs(input: string, output: string, fps: number, audio: boolean): string[] {
  return [
    "-v", "error", "-y", "-i", input,
    "-vf", `fps=${fps},format=yuv420p`,
    ...(audio ? ["-c:a", "copy"] : ["-an"]),
    "-c:v", "libx264", "-preset", "veryfast", "-crf", "18", "-pix_fmt", "yuv420p", "-r", String(fps), "-fps_mode", "cfr",
    "-video_track_timescale", String(fps * 1000), "-movflags", "+faststart", output,
  ];
}

/** The film at `fps` (24 = the editor's own rate: returned as is). */
export async function conformFps(film: Buffer, fps: FilmFps): Promise<Buffer> {
  if (fps === 24) return film;
  const dir = await mkdtemp(join(tmpdir(), "format-"));
  try {
    const f = join(dir, "in.mp4");
    const out = join(dir, "out.mp4");
    await writeFile(f, film);
    const { stdout } = await run("ffprobe", ["-v", "error", "-show_entries", "stream=codec_type", "-of", "csv=p=0", f]);
    await run("ffmpeg", conformArgs(f, out, fps, stdout.includes("audio")));
    return await readFile(out);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** A film file's frame rate (r_frame_rate), rounded; 24 when it can't be read. */
export async function probeFps(file: string): Promise<number> {
  const { stdout } = await run("ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=r_frame_rate", "-of", "csv=p=0", file]);
  const [n, d] = stdout.trim().split("/").map(Number);
  const r = n && d ? n / d : n;
  return r && Number.isFinite(r) ? Math.round(r * 1000) / 1000 : 24;
}
