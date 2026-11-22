import { describe, expect, it } from "vitest";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import type { LlmClient } from "@frameloop/llm";
import { judgeCuts } from "../continuity/judge";
import { cutFrameIndices, type Edl } from "./edl";
import { cutFilm, editFilm, editorPassEnabled } from "./editor";
import { filmFramesAt, measureClip, parseSsimStats } from "./measure";

const run = promisify(execFile);
async function withTemp<T>(fn: (dir: string) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(join(tmpdir(), "fl-edit-test-"));
  try { return await fn(dir); } finally { await rm(dir, { recursive: true, force: true }); }
}
/** A moving test clip (no audio) at 16 fps, like Wan, plus its first frame as the keyframe. */
const clipAndKeyframe = (src: string, seconds = 5, audio = false) =>
  withTemp(async (dir) => {
    const out = join(dir, "c.mp4"), kf = join(dir, "k.png");
    const sound = audio ? ["-f", "lavfi", "-i", "sine=f=440:r=48000", "-shortest", "-c:a", "aac"] : [];
    await run("ffmpeg", ["-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", `${src}=s=320x180:r=16`, ...sound, "-t", String(seconds), "-pix_fmt", "yuv420p", out]);
    await run("ffmpeg", ["-hide_banner", "-loglevel", "error", "-i", out, "-frames:v", "1", kf]);
    return { clip: await readFile(out), keyframe: await readFile(kf) };
  });
const probe = (video: Buffer) =>
  withTemp(async (dir) => {
    const f = join(dir, "f.mp4");
    await writeFile(f, video);
    const { stdout } = await run("ffprobe", ["-v", "error", "-show_entries", "stream=codec_type,nb_frames,duration,r_frame_rate,width,height", "-of", "json", f]);
    return (JSON.parse(stdout) as { streams: { codec_type: string; nb_frames?: string; duration?: string; r_frame_rate: string; width?: number; height?: number }[] }).streams;
  });
/** mean luma of film frame n (0..255) */
const lumaAt = (video: Buffer, n: number) =>
  withTemp(async (dir) => {
    const f = join(dir, "f.mp4");
    await writeFile(f, video);
    const { stdout } = await run("ffmpeg", ["-hide_banner", "-loglevel", "error", "-i", f, "-vf", `select=eq(n\\,${n}),scale=16:9,format=gray`, "-frames:v", "1", "-f", "rawvideo", "-"], { encoding: "buffer" });
    return [...stdout].reduce((a, b) => a + b, 0) / stdout.length;
  });

describe("editor pass flag", () => {
  it("is off by default; EDITOR_PASS=1 or params.editorPass turns it on; params false wins", () => {
    expect(editorPassEnabled({})).toBe(false);
    expect(editorPassEnabled({ EDITOR_PASS: "1" })).toBe(true);
    expect(editorPassEnabled({}, true)).toBe(true);
    expect(editorPassEnabled({ EDITOR_PASS: "1" }, false)).toBe(false);
  });
});

describe("editor pass: measuring", () => {
  it("parses ffmpeg ssim stats lines", () => {
    expect(parseSsimStats("n:1 Y:0.99 All:0.987000 (18.9)\nn:2 Y:0.5 All:0.512 (3.1)\n")).toEqual([0.987, 0.512]);
  });
  it("measures every frame: SSIM ~1 on the first frame (its keyframe), motion > 0 on a moving clip", async () => {
    const { clip, keyframe } = await clipAndKeyframe("testsrc2", 2);
    const m = await measureClip(clip, keyframe);
    expect(m.fps).toBe(16);
    expect(m.ssim).toHaveLength(32);
    expect(m.motion).toHaveLength(32);
    expect(m.ssim[0]).toBeGreaterThan(0.95);
    expect(Math.max(...m.motion)).toBeGreaterThan(0);
    expect(m.drift!.every((d) => !d)).toBe(true);
  });
});

describe("editor pass: cutting from an EDL", () => {
  it("cuts exactly the EDL's frames: hard cut + dissolve + fades, audio as long as the picture", async () => {
    const a = await clipAndKeyframe("testsrc2", 3), b = await clipAndKeyframe("smptebars", 3, true), c = await clipAndKeyframe("testsrc", 3);
    const edl: Edl = {
      entries: [
        { shotId: "a", inSec: 0.5, outSec: 2.5, cutIn: "fade_in", cutInSec: 0.5, reason: "t" },
        { shotId: "b", inSec: 0, outSec: 2, cutIn: "hard", reason: "t" },
        { shotId: "c", inSec: 0.25, outSec: 2.75, cutIn: "dissolve", cutInSec: 0.5, reason: "t" },
      ],
      fadeOutSec: 0.8,
      look: { heroShotId: "c", grade: "a7-v2", grain: 0 },
    };
    const film = await cutFilm([a.clip, b.clip, c.clip], edl, { size: { width: 320, height: 180 }, grade: true });
    const s = await probe(film);
    const v = s.find((x) => x.codec_type === "video")!, au = s.find((x) => x.codec_type === "audio")!;
    expect([v.width, v.height, v.r_frame_rate]).toEqual([320, 180, "24/1"]);
    expect(Number(v.nb_frames)).toBe(48 + 48 + 60 - 12); // 6.0 s
    expect(Math.abs(Number(au.duration) - 6)).toBeLessThan(0.03);
    expect(await lumaAt(film, 0)).toBeLessThan(8); // fade in from black
    expect(await lumaAt(film, 143)).toBeLessThan(10); // fade out to black
    expect(await lumaAt(film, 60)).toBeGreaterThan(40);
  });

  it("the whole pass on 3 clips: EDL on the plan, colour match + grade applied, cut frames extracted for the cut check", async () => {
    const shots = await Promise.all(["testsrc2", "smptebars", "testsrc"].map((src) => clipAndKeyframe(src, 5)));
    const { film, edl } = await editFilm(shots.map((x, i) => ({ id: `s${i + 1}`, plannedSec: [3, 3, 4][i]!, payoff: i === 2, ...x })), { size: { width: 320, height: 180 } });
    expect(edl.entries.map((e) => e.cutIn)).toEqual(["fade_in", "hard", "hard"]);
    expect(edl.look).toMatchObject({ heroShotId: "s3", grade: "a7-v2", grain: 0, match: 0.6 });
    const frames = Number((await probe(film)).find((x) => x.codec_type === "video")!.nb_frames);
    expect(Math.abs(frames / 24 - 10)).toBeLessThanOrEqual(0.5);
    for (const e of edl.entries) expect(e.reason).toMatch(/^window \d\.\d\d-\d\.\d\d s, score \d\.\d\d \(min SSIM/);
    const idx = cutFrameIndices(edl);
    expect(idx).toEqual([{ from: "s1", to: "s2", last: 71, first: 72 }, { from: "s2", to: "s3", last: 143, first: 144 }]);
    const pngs = await filmFramesAt(film, idx.flatMap((c) => [c.last, c.first]));
    expect(pngs.every((p) => p.subarray(1, 4).toString() === "PNG")).toBe(true);
  });
});

describe("editor pass: the cut check (§8), with a fake client (no LLM call)", () => {
  it("asks once per cut with the two frames in order and counts k/n", async () => {
    const calls: { prompt: string; images: number }[] = [];
    const replies = [
      { person: { answer: "yes", reason: "same hiker" }, place: { answer: "yes", reason: "same ridge" }, light: { answer: "yes", reason: "dawn" }, direction: { answer: "n/a", reason: "static" }, reason: "flows" },
      { person: { answer: "yes", reason: "same hiker" }, place: { answer: "yes", reason: "same ridge" }, light: { answer: "no", reason: "sun jumps up" }, direction: { answer: "yes", reason: "kept" }, reason: "light jumps" },
    ];
    const fake = { structured: async (_s: unknown, req: { prompt: string; images: unknown[] }) => { calls.push({ prompt: req.prompt, images: req.images.length }); return { value: replies[calls.length - 1], repairs: 0, model: "fake" }; } } as unknown as LlmClient;
    const png = Buffer.from("x");
    const v = await judgeCuts(fake, [
      { from: { id: "s1", action: "wide" }, to: { id: "s2", action: "climbs" }, last: png, first: png },
      { from: { id: "s2", action: "climbs", endState: "hand on ledge" }, to: { id: "s3", action: "reaches the top" }, last: png, first: png },
    ]);
    expect(calls.map((c) => c.images)).toEqual([2, 2]);
    expect(calls[1]!.prompt).toContain("(it ends: hand on ledge)");
    expect(v.map((x) => [x.from, x.to, x.continuous, x.problems])).toEqual([["s1", "s2", true, []], ["s2", "s3", false, ["light: sun jumps up"]]]);
  });
});
