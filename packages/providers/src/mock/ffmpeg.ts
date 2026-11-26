import { execFile } from "node:child_process";
import { promisify } from "node:util";

const run = promisify(execFile);

/** Run ffmpeg with an argument list (never a shell string, so prompts cannot inject commands). */
export async function ffmpeg(args: string[]): Promise<void> {
  await run("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", ...args], { maxBuffer: 10 * 1024 * 1024 });
}

let drawtext: Promise<boolean> | undefined;

/**
 * Some ffmpeg builds lack freetype (no drawtext filter), and some have it but no default font (Windows builds without
 * fontconfig: "Cannot find a valid font"). Detect once by really drawing one character, and adapt.
 */
export function hasDrawtext(): Promise<boolean> {
  drawtext ??= run("ffmpeg", ["-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", "color=c=black:s=32x32", "-vf", "drawtext=text='x':fontsize=12:fontcolor=white", "-frames:v", "1", "-f", "null", "-"])
    .then(() => true)
    .catch(() => false);
  return drawtext;
}

/** Text for drawtext: strip characters that have meaning in ffmpeg filter syntax. */
export function safeText(text: string, max = 60): string {
  return text.replace(/[^a-zA-Z0-9 .,!?-]/g, " ").slice(0, max);
}
