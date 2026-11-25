/**
 * WORKFLOWS_PLAN §4h (Phase 6d): cutting the user's real video ($0, ffmpeg, local). The segment keeps its own sound
 * (their voice); the frame is the segment's LAST frame, so the first generated shot after it can start from reality.
 * Plus the measurements segmentPicker needs: scene cuts and pauses in the speech.
 */
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import type { Measured } from "@frameloop/shared";

const run = promisify(execFile);
async function inTmp<T>(src: Buffer, fn: (file: string, dir: string) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(join(tmpdir(), "frameloop-real-"));
  try { const f = join(dir, "src.mp4"); await writeFile(f, src); return await fn(f, dir); } finally { await rm(dir, { recursive: true, force: true }).catch(() => undefined); }
}

/** The frame at `sec` (the segment's last frame) as PNG. */
export async function realFrame(video: Buffer, sec: number): Promise<Buffer> {
  return inTmp(video, async (f, dir) => {
    const out = join(dir, "frame.png");
    await run("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", "-ss", Math.max(0, sec - 0.05).toFixed(4), "-i", f, "-frames:v", "1", out]);
    return readFile(out);
  });
}

/** The segment [inSec, outSec) re-encoded (frame-exact cut, H.264 + AAC, its own sound kept). */
export async function realSegment(video: Buffer, inSec: number, outSec: number): Promise<Buffer> {
  return inTmp(video, async (f, dir) => {
    const out = join(dir, "seg.mp4");
    await run("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", "-i", f, "-ss", inSec.toFixed(4), "-t", Math.max(0.1, outSec - inSec).toFixed(4), "-c:v", "libx264", "-preset", "veryfast", "-crf", "18", "-pix_fmt", "yuv420p", "-c:a", "aac", "-movflags", "+faststart", out]);
    return readFile(out);
  });
}

/** Scene cuts (ffmpeg scene score > 0.3) and pauses (silencedetect, -30 dB, >= 0.25 s) of a real video. */
export async function measureReal(video: Buffer): Promise<Measured> {
  return inTmp(video, async (f) => {
    const { stdout } = await run("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", f]);
    const durationSec = Number(stdout.trim());
    const sc = await run("ffmpeg", ["-hide_banner", "-i", f, "-vf", "select='gt(scene,0.3)',showinfo", "-an", "-f", "null", "-"], { maxBuffer: 32 * 1024 * 1024 }).then((r) => r.stderr, (e: { stderr?: string }) => e.stderr ?? "");
    const sceneCuts = [...sc.matchAll(/pts_time:([\d.]+)/g)].map((m) => Number(m[1]));
    const si = await run("ffmpeg", ["-hide_banner", "-i", f, "-af", "silencedetect=noise=-30dB:d=0.25", "-vn", "-f", "null", "-"], { maxBuffer: 32 * 1024 * 1024 }).then((r) => r.stderr, (e: { stderr?: string }) => e.stderr ?? "");
    const starts = [...si.matchAll(/silence_start: ([\d.]+)/g)].map((m) => Number(m[1]));
    const ends = [...si.matchAll(/silence_end: ([\d.]+)/g)].map((m) => Number(m[1]));
    const silences = starts.map((s, i) => ({ startSec: s, endSec: ends[i] ?? durationSec }));
    return { durationSec, sceneCuts, silences };
  });
}
