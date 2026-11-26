/**
 * Round 2c E: uploads never dead-end. Another common type is converted with ffmpeg (stills -> PNG, videos -> MP4,
 * recordings -> M4A), and a too-long video / recording is cut to the user's in / out (the composer's picker) instead
 * of being refused after the upload. ffmpeg runs with an argument list, never a shell string.
 */
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);

export interface MediaStore { get(key: string): Promise<Buffer>; put(key: string, body: Buffer, contentType: string): Promise<void>; remove(key: string): Promise<void> }

/** The ffmpeg arguments for a conversion and / or a cut (in / out in seconds). Pure, so it is tested without ffmpeg. */
export function ffmpegArgs(input: string, output: string, toMime: string, cut?: { inSec: number; outSec: number }): string[] {
  const trim = cut ? ["-ss", cut.inSec.toFixed(3), "-to", cut.outSec.toFixed(3)] : [];
  const codec = toMime.startsWith("image/") ? ["-frames:v", "1"]
    : toMime.startsWith("video/") ? ["-c:v", "libx264", "-pix_fmt", "yuv420p", "-preset", "veryfast", "-crf", "20", "-c:a", "aac", "-b:a", "160k", "-movflags", "+faststart"]
    : ["-vn", "-c:a", "aac", "-b:a", "160k"];
  return ["-hide_banner", "-loglevel", "error", "-y", "-i", input, ...trim, ...codec, output];
}

/**
 * Convert and / or cut a stored upload; the result replaces it (new key with the new extension). Returns the new key,
 * type and size. A file ffmpeg cannot read throws (the caller says so plainly and keeps nothing).
 */
export async function transcodeUpload(store: MediaStore, key: string, to: { mimeType: string; ext: string }, cut?: { inSec: number; outSec: number }): Promise<{ key: string; mimeType: string; sizeBytes: number }> {
  const dir = await mkdtemp(join(tmpdir(), "upload-"));
  try {
    const input = join(dir, "in");
    const output = join(dir, `out.${to.ext}`);
    await writeFile(input, await store.get(key));
    await run("ffmpeg", ffmpegArgs(input, output, to.mimeType, cut), { maxBuffer: 10 * 1024 * 1024 });
    const body = await readFile(output);
    const next = key.replace(/\.[a-z0-9]+$/i, "") + (cut ? `-cut` : "") + `.${to.ext}`;
    await store.put(next, body, to.mimeType);
    if (next !== key) await store.remove(key).catch(() => undefined);
    return { key: next, mimeType: to.mimeType, sizeBytes: body.length };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** The format a cut keeps: MP4 for video, M4A for audio (re-encoded so the cut is frame-accurate). */
export function cutTarget(kind: "video" | "audio"): { mimeType: string; ext: string } {
  return kind === "video" ? { mimeType: "video/mp4", ext: "mp4" } : { mimeType: "audio/mp4", ext: "m4a" };
}
