import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);
const ffmpeg = (args: string[]) => run("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", ...args], { maxBuffer: 10 * 1024 * 1024 });

export const FILM = { width: 832, height: 480, fps: 24 } as const;

/**
 * Join shot clips into one film (SPEC §6.5).
 * 1. normalise every clip to the same size, frame rate, codec and audio layout
 *    (letterboxed to 832x480, 24fps, H.264 yuv420p, silent stereo AAC), because
 *    clips from different models rarely match;
 * 2. concat with the concat demuxer, stream copy (no second re-encode).
 */
export async function assembleFilm(clips: Buffer[], size: { width: number; height: number } = FILM, hasAudio: boolean[] = []): Promise<Buffer> {
  const W = size.width, H = size.height;
  if (clips.length === 0) throw new Error("no shots to assemble");
  const dir = await mkdtemp(join(tmpdir(), "frameloop-film-"));
  try {
    const parts: string[] = [];
    for (const [i, clip] of clips.entries()) {
      const input = join(dir, `in${i}.mp4`);
      const part = join(dir, `part${i}.mp4`);
      await writeFile(input, clip);
      await ffmpeg([
        "-i", input,
        "-f", "lavfi", "-i", "anullsrc=r=48000:cl=stereo", // silent track for clips without audio, so every part has the same streams
        "-vf", `scale=${W}:${H}:force_original_aspect_ratio=decrease,pad=${W}:${H}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=${FILM.fps},format=yuv420p`,
        "-map", "0:v:0", "-map", hasAudio[i] ? "0:a:0" : "1:a:0", "-shortest", // keep generated audio (Seedance) when present
        "-c:v", "libx264", "-preset", "veryfast", "-crf", "20",
        "-c:a", "aac", "-ar", "48000", "-ac", "2",
        part,
      ]);
      parts.push(part);
    }
    const list = join(dir, "list.txt");
    await writeFile(list, parts.map((p) => `file '${p}'`).join("\n"));
    const out = join(dir, "film.mp4");
    await ffmpeg(["-f", "concat", "-safe", "0", "-i", list, "-c", "copy", "-movflags", "+faststart", out]);
    return await readFile(out);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
