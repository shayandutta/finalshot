import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);
const ffmpeg = (args: string[]) => run("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", ...args], { maxBuffer: 10 * 1024 * 1024 });

export const FILM = { width: 832, height: 480, fps: 24 } as const;

async function probe(file: string): Promise<{ duration: number; audio: boolean }> {
  const { stdout } = await run("ffprobe", ["-v", "error", "-show_entries", "stream=codec_type:format=duration", "-of", "json", file]);
  const j = JSON.parse(stdout) as { streams?: { codec_type?: string }[]; format?: { duration?: string } };
  return { duration: Number(j.format?.duration ?? 0), audio: !!j.streams?.some((s) => s.codec_type === "audio") };
}

/**
 * Join shot clips into one film (SPEC §6.5, QUICKSTART_MASTERPLAN §5.8).
 * ONE ffmpeg pass with the concat filter (not the concat demuxer + stream copy,
 * which left audio/video timestamp gaps on short clips: the Paratha film came
 * out at 48000/1001 fps with a wrong duration). Every clip is:
 * - deflickered (few-step video models pulse in brightness, QUICKSTART_MASTERPLAN §5.10 item 7),
 * - scaled + padded to the film size, constant 24 fps, yuv420p,
 * - cut to a whole number of frames (round(duration * 24)),
 * - given audio of exactly that length (its own, padded/trimmed, or silence).
 * Output: H.264 + AAC, constant 24 fps, +faststart. Duration = sum of clips.
 */
export async function assembleFilm(clips: Buffer[], size: { width: number; height: number } = FILM, hasAudio: boolean[] = []): Promise<Buffer> {
  const W = size.width, H = size.height, FPS = FILM.fps;
  if (clips.length === 0) throw new Error("no shots to assemble");
  const dir = await mkdtemp(join(tmpdir(), "frameloop-film-"));
  try {
    const inputs: string[] = [];
    const filters: string[] = [];
    const pairs: string[] = [];
    let n = 0; // ffmpeg input index
    for (const [i, clip] of clips.entries()) {
      const file = join(dir, `in${i}.mp4`);
      await writeFile(file, clip);
      const info = await probe(file);
      const frames = Math.max(1, Math.round(info.duration * FPS));
      const seconds = (frames / FPS).toFixed(6);
      const v = n++;
      inputs.push("-i", file);
      // tpad clones the last frame if the source is a few frames short; trim makes the count exact
      filters.push(
        `[${v}:v]deflicker=mode=pm:size=5,scale=${W}:${H}:force_original_aspect_ratio=decrease,pad=${W}:${H}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=${FPS},format=yuv420p,tpad=stop_mode=clone:stop_duration=1,trim=end_frame=${frames},setpts=PTS-STARTPTS[v${i}]`,
      );
      if (hasAudio[i] ?? info.audio) {
        filters.push(`[${v}:a]aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,apad,atrim=end=${seconds},asetpts=PTS-STARTPTS[a${i}]`);
      } else {
        const a = n++;
        inputs.push("-f", "lavfi", "-t", seconds, "-i", "anullsrc=r=48000:cl=stereo");
        filters.push(`[${a}:a]aformat=sample_fmts=fltp:channel_layouts=stereo,atrim=end=${seconds},asetpts=PTS-STARTPTS[a${i}]`);
      }
      pairs.push(`[v${i}][a${i}]`);
    }
    filters.push(`${pairs.join("")}concat=n=${clips.length}:v=1:a=1[v][a]`);
    const out = join(dir, "film.mp4");
    await ffmpeg([
      ...inputs,
      "-filter_complex", filters.join(";"),
      "-map", "[v]", "-map", "[a]",
      "-c:v", "libx264", "-preset", "veryfast", "-crf", "20", "-pix_fmt", "yuv420p", "-r", String(FPS), "-fps_mode", "cfr",
      "-video_track_timescale", String(FPS * 1000),
      "-c:a", "aac", "-ar", "48000", "-ac", "2",
      "-movflags", "+faststart",
      out,
    ]);
    return await readFile(out);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
