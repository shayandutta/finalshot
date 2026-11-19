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

/**
 * Grab PNG frames at the given fractions of the video (SPEC §6.3: 25% and 75%).
 * Works in a temp folder that is always cleaned up.
 */
export async function extractFrames(video: Buffer, fractions: number[]): Promise<Buffer[]> {
  const dir = await mkdtemp(join(tmpdir(), "frameloop-frames-"));
  try {
    const input = join(dir, "in.mp4");
    await writeFile(input, video);
    const duration = await probeDuration(input);
    const frames: Buffer[] = [];
    for (const [i, f] of fractions.entries()) {
      const out = join(dir, `f${i}.png`);
      // -ss before -i seeks fast; one frame out
      await run("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", "-ss", (duration * f).toFixed(3), "-i", input, "-frames:v", "1", out]);
      frames.push(await readFile(out));
    }
    return frames;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
