/**
 * Gap #10: a fake multi-shot clip (ffmpeg lavfi: three solid colours with hard cuts, a tone underneath) is split back
 * into per-shot clips at the detected cuts. $0, local ffmpeg.
 */
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import { probeVideo } from "../media/frames";
import { sceneCuts, splitMultiShot } from "./multiShotSplit";

const run = promisify(execFile);

/** Solid colour segments of the given seconds (24 fps, 320x180), hard cuts between them; a sine tone when `audio`. */
async function fakeMultiShot(segments: { color: string; sec: number }[], audio = false): Promise<Buffer> {
  const dir = await mkdtemp(join(tmpdir(), "ms-fake-"));
  try {
    const out = join(dir, "ms.mp4");
    const inputs = segments.flatMap((s) => ["-f", "lavfi", "-i", `color=c=${s.color}:s=320x180:r=24:d=${s.sec}`]);
    const total = segments.reduce((t, s) => t + s.sec, 0);
    const a = audio ? ["-f", "lavfi", "-i", `sine=frequency=440:duration=${total}`] : [];
    const filter = `${segments.map((_, i) => `[${i}:v]`).join("")}concat=n=${segments.length}:v=1:a=0[v]`;
    await run("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", ...inputs, ...a, "-filter_complex", filter, "-map", "[v]", ...(audio ? ["-map", `${segments.length}:a`, "-c:a", "aac"] : []), "-c:v", "libx264", "-pix_fmt", "yuv420p", "-shortest", out]);
    return await readFile(out);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** The mean RGB of a clip's frame n (1x1 scale). */
async function rgbAt(video: Buffer, where: "first" | "last"): Promise<[number, number, number]> {
  const dir = await mkdtemp(join(tmpdir(), "ms-rgb-"));
  try {
    const f = join(dir, "v.mp4");
    await (await import("node:fs/promises")).writeFile(f, video);
    const args = where === "first" ? ["-i", f, "-frames:v", "1"] : ["-sseof", "-0.2", "-i", f, "-update", "1"];
    const { stdout } = await run("ffmpeg", ["-hide_banner", "-loglevel", "error", ...args, "-vf", "scale=1:1", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"], { encoding: "buffer", maxBuffer: 1 << 20 }) as unknown as { stdout: Buffer };
    const px = stdout.subarray(stdout.length - 3);
    return [px[0]!, px[1]!, px[2]!];
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
const isRed = ([r, g, b]: number[]) => r! > 180 && g! < 80 && b! < 80;
const isGreen = ([r, g, b]: number[]) => g! > 90 && r! < 80 && b! < 80;
const isBlue = ([r, g, b]: number[]) => b! > 180 && r! < 80 && g! < 80;

describe("multi-shot split", () => {
  it("finds the hard cuts", async () => {
    const clip = await fakeMultiShot([{ color: "red", sec: 2 }, { color: "green", sec: 3 }, { color: "blue", sec: 2 }]);
    const cuts = await sceneCuts(clip);
    expect(cuts).toHaveLength(2);
    expect(cuts[0]).toBeCloseTo(2, 1);
    expect(cuts[1]).toBeCloseTo(5, 1);
  });

  it("splits at the detected cuts even when the model's timing differs from the plan; each part is one shot", async () => {
    // planned 3 + 3 + 3 s, the model made 2 + 3 + 2: the detected cuts win (inside the window)
    const clip = await fakeMultiShot([{ color: "red", sec: 2 }, { color: "green", sec: 3 }, { color: "blue", sec: 2 }], true);
    const r = await splitMultiShot(clip, [3, 3, 3]);
    expect(r.cuts.map((c) => c.source)).toEqual(["scene cut (ffmpeg)", "scene cut (ffmpeg)"]);
    expect(r.parts).toHaveLength(3);
    const lens = await Promise.all(r.parts.map(async (p) => (await probeVideo(p)).duration));
    expect(lens[0]).toBeCloseTo(2, 0);
    expect(lens[1]).toBeCloseTo(3, 0);
    expect(lens[2]).toBeCloseTo(2, 0);
    expect((await probeVideo(r.parts[0]!)).audio).toBe(true); // the sound stays with each part
    const checks = [[isRed, isRed], [isGreen, isGreen], [isBlue, isBlue]] as const;
    for (let i = 0; i < 3; i++) {
      expect(checks[i]![0](await rgbAt(r.parts[i]!, "first"))).toBe(true);
      expect(checks[i]![1](await rgbAt(r.parts[i]!, "last"))).toBe(true); // no frame of the next shot leaks in
    }
  });

  it("no cut found (one continuous take): cuts at the planned times, recorded as planned", async () => {
    const clip = await fakeMultiShot([{ color: "red", sec: 6 }]);
    const r = await splitMultiShot(clip, [2, 4]);
    expect(r.cuts).toEqual([{ at: 2, source: "planned (no cut found)" }]);
    expect((await probeVideo(r.parts[0]!)).duration).toBeCloseTo(2, 0);
    expect((await probeVideo(r.parts[1]!)).duration).toBeCloseTo(4, 0);
  });
});
