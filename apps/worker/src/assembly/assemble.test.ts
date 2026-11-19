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
const clip = (size: string, fps: number, seconds: number) =>
  withTemp(async (dir) => {
    const out = join(dir, "c.mp4");
    await run("ffmpeg", ["-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", `testsrc=s=${size}:r=${fps}:d=${seconds}`, "-pix_fmt", "yuv420p", out]);
    return readFile(out);
  });

const probe = (video: Buffer) =>
  withTemp(async (dir) => {
    const file = join(dir, "f.mp4");
    await writeFile(file, video);
    const { stdout } = await run("ffprobe", ["-v", "error", "-show_entries", "format=duration:stream=codec_type,width,height,r_frame_rate", "-of", "json", file]);
    return JSON.parse(stdout) as { format: { duration: string }; streams: { codec_type: string; width?: number; height?: number; r_frame_rate: string }[] };
  });

describe("assembleFilm", () => {
  it("joins clips of different sizes and frame rates into one 832x480 24fps film", async () => {
    const film = await assembleFilm([await clip("640x360", 30, 2), await clip("320x240", 25, 1), await clip("832x480", 24, 3)]);
    const info = await probe(film);
    const video = info.streams.find((s) => s.codec_type === "video")!;
    expect([video.width, video.height, video.r_frame_rate]).toEqual([832, 480, "24/1"]);
    expect(info.streams.some((s) => s.codec_type === "audio")).toBe(true);
    expect(Number(info.format.duration)).toBeCloseTo(6, 0); // 2 + 1 + 3 seconds
  }, 60_000);

  it("refuses an empty shot list", async () => {
    await expect(assembleFilm([])).rejects.toThrow("no shots");
  });
});
