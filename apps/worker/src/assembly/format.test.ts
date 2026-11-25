import { describe, expect, it } from "vitest";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { centreCropOf } from "@frameloop/shared";
import { buildEdl, entryFrames, type ClipMeasure } from "./edl";
import { cutFilm } from "./editor";
import { conformArgs, conformFps, probeFps } from "./format";

/** Gap #13 formats on generated clips (ffmpeg lavfi, no people). $0, no model, no LLM. */
const run = promisify(execFile);
async function withTemp<T>(fn: (dir: string) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(join(tmpdir(), "fl-format-test-"));
  try { return await fn(dir); } finally { await rm(dir, { recursive: true, force: true }); }
}
/** a 16:9 render (like Veo / Wan for a scope film), with a tone so the audio path is covered */
const clip = (src: string, seconds = 2) => withTemp(async (dir) => {
  const out = join(dir, "c.mp4");
  await run("ffmpeg", ["-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", `${src}=s=320x180:r=16`, "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000", "-t", String(seconds), "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", out]);
  return readFile(out);
});
const probe = (video: Buffer) => withTemp(async (dir) => {
  const f = join(dir, "f.mp4");
  await writeFile(f, video);
  const { stdout } = await run("ffprobe", ["-v", "error", "-show_entries", "stream=codec_type,width,height:format=duration", "-of", "json", f]);
  const j = JSON.parse(stdout) as { streams: { codec_type: string; width?: number; height?: number }[]; format: { duration: string } };
  const v = j.streams.find((s) => s.codec_type === "video")!;
  return { width: v.width!, height: v.height!, duration: Number(j.format.duration), audio: j.streams.some((s) => s.codec_type === "audio"), fps: await probeFps(f) };
});
const flat = (sec: number, fps = 16): ClipMeasure => ({ fps, ssim: Array(Math.round(sec * fps)).fill(0.9), motion: Array(Math.round(sec * fps)).fill(1) });

describe("gap #13: scope crop and fps conform", () => {
  it("conformArgs: fps filter + constant rate; audio copied when present, dropped when not", () => {
    const a = conformArgs("in.mp4", "out.mp4", 30, true);
    expect(a.join(" ")).toMatch(/-vf fps=30,format=yuv420p -c:a copy .*-r 30 -fps_mode cfr -video_track_timescale 30000/);
    expect(conformArgs("in.mp4", "out.mp4", 25, false)).toContain("-an");
  });

  it("a 16:9 render cut to a scope film (centre crop), then conformed to 30 and 25 fps: size, rate and length probed", async () => {
    const clips = await Promise.all(["testsrc2", "smptebars"].map((s) => clip(s)));
    const edl = buildEdl([{ id: "a", plannedSec: 2, clipSec: 2, measure: flat(2) }, { id: "b", plannedSec: 2, clipSec: 2, measure: flat(2) }]);
    const size = { width: 320, height: 134 }; // 2.388: the scope frame at test scale (even sizes)
    expect(centreCropOf(320, 180, "2.39:1").keepH).toBeCloseTo(134 / 180, 2);
    const film = await cutFilm(clips, edl, { size, grade: false });
    const f24 = await probe(film);
    expect([f24.width, f24.height, f24.fps]).toEqual([320, 134, 24]);
    expect(f24.duration).toBeCloseTo(entryFrames(edl).total / 24, 1);

    expect(await conformFps(film, 24)).toBe(film); // the default: untouched, same Buffer
    for (const fps of [30, 25] as const) {
      const out = await probe(await conformFps(film, fps));
      expect([out.width, out.height, out.fps]).toEqual([320, 134, fps]);
      expect(out.duration).toBeCloseTo(f24.duration, 1); // frame repetition keeps the length (and the audio's sync)
      expect(out.audio).toBe(f24.audio);
    }
  }, 120_000);
});
