/**
 * GAPS_1126 #10: split a multi-shot clip back into one clip per shot. Neither Kling 3 nor Seedance 2.0 returns cut times
 * (fal OpenAPI output schemas, read 2026-11-26: `video` only / `video`, `seed`, `last_frame`), so the cuts are found
 * here: ffmpeg's scene score (`select='gt(scene,T)'` + showinfo) gives the hard cuts, and each planned boundary (the
 * planned seconds scaled to the real clip) takes the detected cut nearest to it inside a window, else the planned time
 * (shared chooseCuts; every cut records which). Each part is re-encoded (H.264, frame-accurate output seeking, the
 * audio kept when the clip has any). $0, local.
 */
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { chooseCuts, plannedCuts } from "@frameloop/shared";
import { probeVideo } from "../media/frames";

const run = promisify(execFile);

/**
 * The scene-change score above which a frame starts a new shot (NOT MEASURED on real Kling / Seedance cuts). Scored on
 * RGB frames: on the YUV frames a red -> green cut of similar brightness scored < 0.01 and was missed (test fixture).
 */
export const SCENE_CUT_THRESHOLD = 0.3;

/** Times (s) of the frames whose scene score passes the threshold (hard cuts). */
export async function sceneCuts(video: Buffer, threshold = SCENE_CUT_THRESHOLD): Promise<number[]> {
  const dir = await mkdtemp(join(tmpdir(), "frameloop-cuts-"));
  try {
    const f = join(dir, "in.mp4");
    await writeFile(f, video);
    const { stderr } = await run("ffmpeg", ["-hide_banner", "-nostats", "-i", f, "-an", "-vf", `scale=320:-2,format=rgb24,select='gt(scene,${threshold})',showinfo`, "-f", "null", "-"], { maxBuffer: 64 * 1024 * 1024 });
    return [...String(stderr).matchAll(/pts_time:\s*([0-9.]+)/g)].map((m) => Math.round(Number(m[1]) * 1000) / 1000).filter((t) => Number.isFinite(t) && t > 0);
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}

export type SplitCut = { at: number; source: "scene cut (ffmpeg)" | "planned (no cut found)" };
export type SplitResult = { parts: Buffer[]; cuts: SplitCut[]; detected: number[]; clipSec: number; planned: number[] };

/** Split the group's clip into `durations.length` parts at the chosen cuts. */
export async function splitMultiShot(video: Buffer, durations: number[]): Promise<SplitResult> {
  const probe = await probeVideo(video);
  const clipSec = probe.duration;
  const planned = plannedCuts(durations, clipSec);
  const detected = await sceneCuts(video);
  const cuts = chooseCuts(planned, detected, clipSec);
  const bounds = [0, ...cuts.map((c) => c.at), clipSec];
  const dir = await mkdtemp(join(tmpdir(), "frameloop-split-"));
  try {
    const f = join(dir, "in.mp4");
    await writeFile(f, video);
    const parts: Buffer[] = [];
    for (let i = 0; i < durations.length; i++) {
      const out = join(dir, `part${i}.mp4`);
      const a = bounds[i]!, b = bounds[i + 1]!;
      await run("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", "-i", f, "-ss", a.toFixed(3), ...(i < durations.length - 1 ? ["-to", b.toFixed(3)] : []),
        "-c:v", "libx264", "-preset", "veryfast", "-crf", "17", "-pix_fmt", "yuv420p", ...(probe.audio ? ["-c:a", "aac", "-b:a", "192k"] : ["-an"]), "-movflags", "+faststart", out], { maxBuffer: 64 * 1024 * 1024 });
      parts.push(await readFile(out));
    }
    return { parts, cuts, detected, clipSec: Math.round(clipSec * 1000) / 1000, planned };
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}
