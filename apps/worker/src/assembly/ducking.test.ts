/** VO lane ducking (sound.ts): music + ambience under the voice. ffmpeg on lavfi tones / noise only ($0, no people). */
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import { resolveAmbience, type AmbienceKey } from "./ambience";
import { mixSound, speechDuckRanges, SPEECH_DUCK, type AmbienceCue } from "./sound";

const run = promisify(execFile);
const tmp = async <T>(fn: (dir: string) => Promise<T>) => {
  const dir = await mkdtemp(join(tmpdir(), "fl-duck-test-"));
  try { return await fn(dir); } finally { await rm(dir, { recursive: true, force: true }); }
};
const gen = (lavfi: string[], ext: string, extra: string[] = []) => tmp(async (dir) => {
  const f = join(dir, `x.${ext}`);
  await run("ffmpeg", ["-hide_banner", "-loglevel", "error", ...lavfi, ...extra, f]);
  return readFile(f);
});
/** A 6 s silent test-pattern film, a 330 Hz music bed, a 120 Hz "voice" speaking from 2 to 4 s. */
const film6 = () => gen(["-f", "lavfi", "-i", "testsrc=s=160x90:r=24:d=6", "-f", "lavfi", "-i", "anullsrc=r=48000:cl=stereo", "-t", "6"], "mp4", ["-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest"]);
const music = () => gen(["-f", "lavfi", "-i", "sine=f=330:r=48000:d=7"], "flac", ["-ac", "2"]);
const voice = () => gen(["-f", "lavfi", "-i", "sine=f=120:r=48000:d=6,volume='between(t,2,4)':eval=frame"], "wav", ["-ac", "1"]);
/** Mean level (dB) of one band of the film's audio over [ss, ss + t). */
const bandDb = (film: Buffer, ss: number, t: number, band: string) => tmp(async (dir) => {
  const f = join(dir, "f.mp4");
  await writeFile(f, film);
  const { stderr } = await run("ffmpeg", ["-hide_banner", "-ss", String(ss), "-t", String(t), "-i", f, "-af", `${band},volumedetect`, "-f", "null", "-"]);
  return Number(/mean_volume:\s+(-?[\d.]+)/.exec(stderr)?.[1] ?? -Infinity);
});
const MUSIC_BAND = "bandpass=f=330:width_type=q:w=8,bandpass=f=330:width_type=q:w=8";
const AMB_BAND = "highpass=f=1200,highpass=f=1200"; // the pink room tone (60-1800 Hz) above the music and the voice
const cues: AmbienceCue[] = [{ key: "room_tone", startSec: 0, endSec: 6, fadeInSec: 0, fadeOutSec: 0 }];
const sources = new Map([["room_tone" as AmbienceKey, { ...resolveAmbience("room_tone", { AMBIENCE_DIR: "/nonexistent" }), gainDb: -20 }]]);

describe("VO lane ducking", () => {
  it("speech ranges: the lines, merged across gaps under 0.4 s, at the music's duck", () => {
    const r = speechDuckRanges([{ startSec: 3, endSec: 4 }, { startSec: 0.5, endSec: 1.2 }, { startSec: 1.4, endSec: 2 }, { startSec: 5, endSec: 5 }]);
    expect(r).toEqual([
      { startSec: 0.5, endSec: 2, db: SPEECH_DUCK.musicDb, why: "speech" },
      { startSec: 3, endSec: 4, db: SPEECH_DUCK.musicDb, why: "speech" },
    ]);
    expect(speechDuckRanges([])).toEqual([]);
  });

  it("timed lines: music and ambience duck under the words (level automation)", async () => {
    const out = await mixSound(await film6(), { music: await music(), voice: { audio: await voice() }, cues, gains: [], sources, speech: speechDuckRanges([{ startSec: 2, endSec: 4 }]) });
    const mOut = await bandDb(out.film, 0.5, 1.2, MUSIC_BAND), mIn = await bandDb(out.film, 2.4, 1.2, MUSIC_BAND);
    const aOut = await bandDb(out.film, 0.5, 1.2, AMB_BAND), aIn = await bandDb(out.film, 2.4, 1.2, AMB_BAND);
    expect(mOut - mIn).toBeGreaterThan(-SPEECH_DUCK.musicDb - 2);
    expect(mOut - mIn).toBeLessThan(-SPEECH_DUCK.musicDb + 2);
    expect(aOut - aIn).toBeGreaterThan(-SPEECH_DUCK.ambienceDb - 2);
    expect(aOut - aIn).toBeLessThan(-SPEECH_DUCK.ambienceDb + 2);
  }, 90_000);

  it("no timed lines: both duck by sidechain from the voice", async () => {
    const out = await mixSound(await film6(), { music: await music(), voice: { audio: await voice() }, cues, gains: [], sources });
    const mOut = await bandDb(out.film, 0.5, 1.2, MUSIC_BAND), mIn = await bandDb(out.film, 2.4, 1.2, MUSIC_BAND);
    const aOut = await bandDb(out.film, 0.5, 1.2, AMB_BAND), aIn = await bandDb(out.film, 2.4, 1.2, AMB_BAND);
    expect(mOut - mIn).toBeGreaterThan(4);
    expect(aOut - aIn).toBeGreaterThan(3);
  }, 90_000);

  it("no voice: nothing ducks (films without a voice track mix as before)", async () => {
    const out = await mixSound(await film6(), { music: await music(), cues, gains: [], sources });
    const mOut = await bandDb(out.film, 0.5, 1.2, MUSIC_BAND), mIn = await bandDb(out.film, 2.4, 1.2, MUSIC_BAND);
    expect(Math.abs(mOut - mIn)).toBeLessThan(1);
  }, 90_000);
});
