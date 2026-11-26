/**
 * Gap #16: loudness and continuity MEASURED on a rendered film, made the way the assembly job makes one: lavfi clips
 * (test patterns + tones, no people, $0) cut by the real editor (editFilm: EDL, a contact, a silence beat, the payoff,
 * an end card), then the real sound mix (soundMix: music bed, an ambience bed per place with J-cuts, SFX / hit synths,
 * a voice lane with timed lines, ducking), then the platform pass (normaliseLoudness). Every number is read back with
 * ffmpeg's ebur128 (BS.1770 integrated loudness, true peak) and astats (level per 100 ms window). The measured values
 * are printed (console) so the status report can quote them.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { ambienceKeyFor } from "./ambience";
import { editFilm } from "./editor";
import type { Edl } from "./edl";
import { LOUDNESS_TARGETS, normaliseLoudness, type LoudnessPlatform } from "./loudness";
import { entrySpans, SPEECH_DUCK, soundMix, TARGET_LUFS, TARGET_TP, type SoundPlan } from "./sound";
import { prePayoffSilence } from "./sfx";

const run = promisify(execFile);
let dir = "";
let k = 0;
beforeAll(async () => { dir = await mkdtemp(join(tmpdir(), "fl-film-loud-")); });
afterAll(async () => { await rm(dir, { recursive: true, force: true }); });
const file = async (b: Buffer, ext = "mp4") => { const f = join(dir, `f${k++}.${ext}`); await writeFile(f, b); return f; };
const gen = async (args: string[], ext = "mp4") => { const f = join(dir, `g${k++}.${ext}`); await run("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", ...args, f]); return readFile(f); };
/** A 16 fps Wan-like clip with its own quiet sound (the clip's audio), and its first frame. */
async function clip(src: string, sec: number, toneHz: number) {
  const c = await gen(["-f", "lavfi", "-i", `${src}=s=320x180:r=16`, "-f", "lavfi", "-i", `sine=f=${toneHz}:r=48000,volume=-30dB`, "-t", String(sec), "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-ac", "2", "-shortest"]);
  const kf = join(dir, `k${k++}.png`);
  await run("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", "-i", await file(c), "-frames:v", "1", kf]);
  return { clip: c, keyframe: await readFile(kf), hasAudio: true };
}

/** ebur128 summary: integrated (LUFS), loudness range (LU), true peak (dBTP). */
async function ebur(film: Buffer) {
  const { stderr } = await run("ffmpeg", ["-hide_banner", "-nostats", "-i", await file(film), "-map", "0:a", "-af", "ebur128=peak=true", "-f", "null", "-"], { maxBuffer: 64 * 1024 * 1024 });
  const s = stderr.slice(stderr.lastIndexOf("Summary:"));
  const num = (re: RegExp) => Number(re.exec(s)?.[1] ?? NaN);
  return { lufs: num(/I:\s+(-?[\d.]+) LUFS/), lra: num(/LRA:\s+(-?[\d.]+) LU/), truePeak: num(/Peak:\s+(-?[\d.]+|-inf) dBFS/) };
}
/** RMS level (dB) of every 100 ms window of the film's audio, optionally of one band. */
async function windows(film: Buffer, band = ""): Promise<number[]> {
  const { stdout } = await run("ffmpeg", ["-hide_banner", "-loglevel", "error", "-i", await file(film), "-map", "0:a", "-af", `${band ? `${band},` : ""}aformat=channel_layouts=mono,asetnsamples=n=4800:p=0,astats=metadata=1:reset=1,ametadata=print:key=lavfi.astats.Overall.RMS_level:file=-`, "-f", "null", "-"], { maxBuffer: 64 * 1024 * 1024 });
  return [...stdout.matchAll(/RMS_level=(-?[\d.]+|-inf)/g)].map((m) => (m[1] === "-inf" ? -Infinity : Number(m[1])));
}
const inside = (t: number, r: { startSec: number; endSec: number } | null | undefined, pad = 0) => !!r && t >= r.startSec - pad && t <= r.endSec + pad;

describe("gap #16: a rendered film, measured (editor -> sound mix -> platform loudness)", () => {
  let film: Buffer, edl: Edl, mixed: Awaited<ReturnType<typeof soundMix>>;
  const plan: SoundPlan = {
    shots: [{ id: "s1", locationId: "beach" }, { id: "s2", locationId: "beach" }, { id: "s3", locationId: "kitchen" }, { id: "s4", locationId: null }],
    locations: [{ id: "beach", name: "Dawn beach", description: "a wide beach, low waves" }, { id: "kitchen", name: "Kitchen", description: "a small kitchen", interior: true }],
  };
  // the voice lane: two timed lines (film time); a 150 Hz "voice" speaking only inside them
  const lines = [{ startSec: 1.0, endSec: 2.6 }, { startSec: 5.2, endSec: 6.4 }];

  beforeAll(async () => {
    const c = await Promise.all([clip("testsrc2", 4, 440), clip("smptebars", 5, 520), clip("testsrc", 4, 600), clip("rgbtestsrc", 5, 660)]);
    const shots = [
      { id: "s1", plannedSec: 3, ...c[0]! },
      { id: "s2", plannedSec: 3, ...c[1]!, contact: { what: "the fist meets the pad", at: 0.5, hit: "punch" as const } },
      { id: "s3", plannedSec: 2.5, ...c[2]!, silence: true },
      { id: "s4", plannedSec: 3.5, ...c[3]!, payoff: true },
    ];
    const e = await editFilm(shots, { size: { width: 320, height: 180 }, grade: false, match: false, structure: { endCard: {} } });
    film = e.film; edl = e.edl;
    const T = entrySpans(edl).at(-1)!.end;
    const music = await gen(["-f", "lavfi", "-i", `sine=f=220:r=48000:d=${(T + 1).toFixed(2)},tremolo=f=2:d=0.4`, "-ac", "2"], "flac");
    const voice = await gen(["-f", "lavfi", "-i", `sine=f=150:r=48000:d=${T.toFixed(2)},volume='between(t,1.0,2.6)+between(t,5.2,6.4)':eval=frame,volume=-6dB`, "-ac", "1"], "wav");
    mixed = await soundMix(film, edl, { music: { bytes: music, beats: [], bpm: 100, usd: 0 } as never, plan, keyOf: (id) => ambienceKeyFor(plan.locations!.find((l) => l.id === plan.shots!.find((s) => s.id === id)?.locationId) ?? null), env: { AMBIENCE_DIR: join(dir, "none"), SFX_DIR: join(dir, "none") }, voice: { audio: voice }, speechLines: lines });
  }, 300_000);

  it("the mix lands on -14 LUFS integrated, true peak <= -1.5 dBTP (measured on the encoded film)", async () => {
    const m = await ebur(mixed.film);
    console.log(`[gap16] sound mix: ${m.lufs} LUFS integrated, LRA ${m.lra} LU, true peak ${m.truePeak} dBTP (job record: ${mixed.lufs} LUFS / ${mixed.truePeak} dBTP)`);
    expect(Math.abs(m.lufs - TARGET_LUFS)).toBeLessThanOrEqual(1);
    expect(m.truePeak).toBeLessThanOrEqual(TARGET_TP + 0.05);
    expect(Math.abs(m.lufs - mixed.lufs)).toBeLessThan(0.1); // the job records what the film measures
  }, 120_000);

  it("ambience under every shot: no 100 ms window of digital silence outside the planned silences", async () => {
    const lv = await windows(mixed.film);
    const amb = await windows(mixed.film, "highpass=f=1200,highpass=f=1200"); // the room tone band, above the tones
    // planned quiet: the film's opening fade-in, the pre-payoff silence, the end card (its bed fades under the dissolve)
    const quiet = prePayoffSilence(edl);
    const fadeIn = edl.entries[0]?.cutIn === "fade_in" ? edl.entries[0].cutInSec ?? 0 : 0;
    const cardStart = entrySpans(edl).at(-1)!.start;
    const planned = (t: number) => t < fadeIn || inside(t, quiet, 0.1);
    const holes = lv.map((db, i) => ({ t: i / 10 + 0.05, db })).filter(({ t, db }) => db < -70 && !planned(t) && t < entrySpans(edl).at(-1)!.end - 0.3);
    const ambHoles = amb.map((db, i) => ({ t: i / 10 + 0.05, db })).filter(({ t, db }) => db < -80 && !planned(t) && t < cardStart);
    console.log(`[gap16] ambience band (room tone, > 1.2 kHz): min ${Math.min(...amb.filter((_, i) => i / 10 + 0.05 < cardStart && !planned(i / 10 + 0.05))).toFixed(1)} dB over the shots outside the planned quiet; 100 ms windows of digital silence: ${holes.length}`);
    expect(holes).toEqual([]);
    expect(ambHoles).toEqual([]);
    // every place got its bed, back to back with J-cut overlaps (no gap between beds)
    const beds = mixed.ambience;
    for (let i = 1; i < beds.length; i++) expect(beds[i]!.startSec).toBeLessThanOrEqual(beds[i - 1]!.endSec);
    expect(beds[0]!.startSec).toBe(0);
  }, 120_000);

  it("the music ducks under each timed line, and comes back between them", async () => {
    const mus = await windows(mixed.film, "bandpass=f=220:width_type=q:w=8,bandpass=f=220:width_type=q:w=8");
    const at = (t: number) => mus[Math.floor(t * 10)]!;
    const free = at(0.4), under = at(1.8), between = at(3.6);
    console.log(`[gap16] music band: before the line ${free.toFixed(1)} dB, under the line ${under.toFixed(1)} dB, between lines ${between.toFixed(1)} dB (duck planned ${SPEECH_DUCK.musicDb} dB)`);
    expect(free - under).toBeGreaterThan(-SPEECH_DUCK.musicDb - 3);
    expect(between - under).toBeGreaterThan(-SPEECH_DUCK.musicDb - 3);
    expect(mixed.ducking).toMatchObject({ mode: "speech", musicDb: SPEECH_DUCK.musicDb });
  }, 120_000);

  it.each(["social", "default", "broadcast"] as LoudnessPlatform[])("platform pass %s: integrated within ±1 LU of the target, true peak <= the ceiling", async (platform) => {
    const { film: out, record } = await normaliseLoudness(mixed.film, platform);
    const m = await ebur(out);
    const t = LOUDNESS_TARGETS[platform];
    console.log(`[gap16] ${platform}: ${m.lufs} LUFS (target ${t.lufs}), LRA ${m.lra} LU, true peak ${m.truePeak} dBTP (ceiling ${t.truePeak}); ${record.method}`);
    expect(record.applied).toBe(true);
    expect(Math.abs(m.lufs - t.lufs)).toBeLessThanOrEqual(1);
    expect(m.truePeak).toBeLessThanOrEqual(t.truePeak + 0.05);
  }, 120_000);
});
