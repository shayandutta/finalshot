/** Loudness targets (loudness.ts): pure parts + ffmpeg on generated test clips (lavfi testsrc + tones/noise, no people, $0). */
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import { correctionDb, LOUDNESS_TARGETS, loudnessTargetOf, loudnormLra, normaliseLoudness, parseLoudnormJson } from "./loudness";
import { measureLoudness } from "./sound";

const run = promisify(execFile);

/** A 6 s 320x180 test-pattern clip with the given lavfi audio source. */
async function testClip(audio: string | null): Promise<Buffer> {
  const dir = await mkdtemp(join(tmpdir(), "loud-test-"));
  try {
    const out = join(dir, "c.mp4");
    const a = audio ? ["-f", "lavfi", "-t", "6", "-i", audio] : [];
    await run("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-t", "6", "-i", "testsrc=s=320x180:r=24", ...a, "-c:v", "libx264", "-pix_fmt", "yuv420p", ...(audio ? ["-c:a", "aac", "-ar", "48000", "-ac", "2"] : []), out]);
    return await readFile(out);
  } finally { await rm(dir, { recursive: true, force: true }); }
}
async function loudOf(film: Buffer) {
  const dir = await mkdtemp(join(tmpdir(), "loud-m-"));
  try { const f = join(dir, "f.mp4"); await writeFile(f, film); return await measureLoudness(f); } finally { await rm(dir, { recursive: true, force: true }); }
}
async function frames(film: Buffer): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "loud-v-"));
  try {
    const f = join(dir, "f.mp4"); await writeFile(f, film);
    return (await run("ffprobe", ["-v", "error", "-select_streams", "v:0", "-count_packets", "-show_entries", "stream=nb_read_packets,codec_name", "-of", "csv=p=0", f])).stdout.trim();
  } finally { await rm(dir, { recursive: true, force: true }); }
}

describe("loudness targets: switch and pure parts", () => {
  it("off unless set: env wins, then the film's param, then the plan's field; unknown values = off", () => {
    expect(loudnessTargetOf({})).toBeNull();
    expect(loudnessTargetOf({ LOUDNESS_TARGET: "social" })).toBe("social");
    expect(loudnessTargetOf({ LOUDNESS_TARGET: "off" }, "broadcast")).toBeNull();
    expect(loudnessTargetOf({}, "broadcast")).toBe("broadcast");
    expect(loudnessTargetOf({}, undefined, { loudness: "default" })).toBe("default");
    expect(loudnessTargetOf({}, "loud")).toBeNull();
    expect(LOUDNESS_TARGETS).toEqual({ social: { lufs: -14, truePeak: -1 }, broadcast: { lufs: -23, truePeak: -1 }, default: { lufs: -16, truePeak: -1 } });
  });
  it("parses loudnorm's JSON, keeps LRA wide enough for a linear pass, caps the correction by the true peak", () => {
    const m = parseLoudnormJson(`junk\n[Parsed_loudnorm_0 @ 0x1] \n{\n\t"input_i" : "-30.10",\n\t"input_tp" : "-20.00",\n\t"input_lra" : "12.3",\n\t"input_thresh" : "-40.2",\n\t"target_offset" : "0.1"\n}\n`);
    expect(m.input_i).toBe("-30.10");
    expect(loudnormLra(12.3)).toBe(14);
    expect(loudnormLra(2)).toBe(7);
    expect(loudnormLra(80)).toBe(50);
    expect(correctionDb(-15, -3, { lufs: -14, truePeak: -1 })).toBe(1);
    expect(correctionDb(-15, -1.5, { lufs: -14, truePeak: -1 })).toBe(0.5);
    expect(correctionDb(-15, -1.5, { lufs: -14, truePeak: -1 }, 6)).toBe(1); // gap #16: the limiter holds the peak
  });
});

describe("loudness pass (ffmpeg, generated clips)", () => {
  it.each([
    ["social", "sine=frequency=440:sample_rate=48000,volume=-30dB"],
    ["broadcast", "anoisesrc=color=pink:sample_rate=48000:amplitude=0.5:seed=3,volume=-6dB"],
    ["default", "sine=frequency=220:sample_rate=48000,volume=-12dB"],
  ] as const)("%s: measured LUFS within ±1 LU of the target, true peak under the ceiling, picture untouched", async (platform, src) => {
    const film = await testClip(src);
    const { film: out, record } = await normaliseLoudness(film, platform);
    const t = LOUDNESS_TARGETS[platform];
    const got = await loudOf(out);
    expect(record.applied).toBe(true);
    expect(Math.abs(got.lufs - t.lufs)).toBeLessThanOrEqual(1);
    expect(got.truePeak).toBeLessThanOrEqual(t.truePeak + 0.5);
    expect(Math.abs(record.after!.lufs - got.lufs)).toBeLessThan(0.05);
    expect(record.method).toMatch(/^loudnorm 2-pass (linear|dynamic)/);
    expect(await frames(out)).toBe(await frames(film));
  }, 60_000);
  it("no audio / silent audio: the film comes back as it was, with the reason", async () => {
    const mute = await testClip(null);
    const a = await normaliseLoudness(mute, "social");
    expect(a.film).toBe(mute);
    expect(a.record).toMatchObject({ applied: false, reason: "the film has no audio" });
    const silent = await testClip("anullsrc=r=48000:cl=stereo");
    const b = await normaliseLoudness(silent, "broadcast");
    expect(b.film).toBe(silent);
    expect(b.record.reason).toMatch(/silent/);
  }, 60_000);
});
