import { describe, expect, it } from "vitest";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { assembleFilm } from "./assemble";

const run = promisify(execFile);

async function withTemp<T>(fn: (dir: string) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(join(tmpdir(), "fl-asm-test-"));
  try { return await fn(dir); } finally { await rm(dir, { recursive: true, force: true }); }
}

/** A test clip of a given size, fps and length (no audio, like the video models). */
const clip = (size: string, fps: number, seconds: number | { frames: number }, audio = false) =>
  withTemp(async (dir) => {
    const out = join(dir, "c.mp4");
    const len = typeof seconds === "number" ? ["-t", String(seconds)] : ["-frames:v", String(seconds.frames)];
    const sound = audio ? ["-f", "lavfi", "-i", "sine=f=440:r=48000", "-shortest", "-c:a", "aac"] : [];
    await run("ffmpeg", ["-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", `testsrc=s=${size}:r=${fps}`, ...sound, ...len, "-pix_fmt", "yuv420p", out]);
    return readFile(out);
  });

const probe = (video: Buffer) =>
  withTemp(async (dir) => {
    const file = join(dir, "f.mp4");
    await writeFile(file, video);
    const { stdout } = await run("ffprobe", ["-v", "error", "-show_entries", "format=duration:stream=codec_type,width,height,r_frame_rate,avg_frame_rate,nb_frames,duration", "-of", "json", file]);
    return JSON.parse(stdout) as { format: { duration: string }; streams: { codec_type: string; width?: number; height?: number; r_frame_rate: string; avg_frame_rate: string; nb_frames?: string; duration?: string }[] };
  });

describe("assembleFilm", () => {
  it("joins clips of different sizes and frame rates into one 832x480 24fps film", async () => {
    const film = await assembleFilm([await clip("640x360", 30, 2), await clip("320x240", 25, 1), await clip("832x480", 24, 3)]);
    const info = await probe(film);
    const video = info.streams.find((s) => s.codec_type === "video")!;
    expect([video.width, video.height, video.r_frame_rate]).toEqual([832, 480, "24/1"]);
    expect(info.streams.some((s) => s.codec_type === "audio")).toBe(true);
    expect(Math.abs(Number(info.format.duration) - 6)).toBeLessThan(0.1); // 2 + 1 + 3 seconds
    expect(video.avg_frame_rate).toBe("24/1");
  }, 60_000);

  // regression (QUICKSTART_MASTERPLAN D2): the Paratha film had three 17-frame clips and came out
  // at 48000/1001 fps with a duration that matched nothing
  it("short 17-frame clips: exactly 24 fps, 51 frames, duration = sum of clips", async () => {
    const c = await clip("480x832", 24, { frames: 17 });
    const film = await assembleFilm([c, c, c], { width: 480, height: 832 });
    const info = await probe(film);
    const video = info.streams.find((s) => s.codec_type === "video")!;
    const audio = info.streams.find((s) => s.codec_type === "audio")!;
    expect([video.r_frame_rate, video.avg_frame_rate]).toEqual(["24/1", "24/1"]);
    expect(Number(video.nb_frames)).toBe(51);
    expect(Math.abs(Number(video.duration) - 51 / 24)).toBeLessThan(0.1);
    expect(Math.abs(Number(audio.duration) - 51 / 24)).toBeLessThan(0.1);
    expect(Math.abs(Number(info.format.duration) - 51 / 24)).toBeLessThan(0.1);
  }, 60_000);

  it("keeps a clip's own audio and mixes clips with and without sound at exact 24 fps", async () => {
    const film = await assembleFilm([await clip("640x360", 30, 2, true), await clip("640x360", 25, 1.5)], { width: 832, height: 480 }, [true, false]);
    const info = await probe(film);
    const video = info.streams.find((s) => s.codec_type === "video")!;
    expect([video.r_frame_rate, video.avg_frame_rate]).toEqual(["24/1", "24/1"]);
    expect(Number(video.nb_frames)).toBe(48 + 36);
    expect(Math.abs(Number(info.format.duration) - 3.5)).toBeLessThan(0.1);
  }, 60_000);

  it("refuses an empty shot list", async () => {
    await expect(assembleFilm([])).rejects.toThrow("no shots");
  });
});
