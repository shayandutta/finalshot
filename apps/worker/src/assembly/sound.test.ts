import { describe, expect, it } from "vitest";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import type { MusicComposer } from "@frameloop/providers";
import { NetworkDownError } from "@frameloop/providers";
import { ambienceKeyFor, resolveAmbience, AMBIENCE, type AmbienceKey } from "./ambience";
import type { Edl } from "./edl";
import { ambienceCues, audioEnabled, composeAndSnap, entrySpans, gainExpr, JCUT_SEC, loudnessGainDb, measureLoudness, mixSound, musicLoopsFor, musicGainRanges, musicPrompt, snapToBeats, TARGET_LUFS, type SnapLimit } from "./sound";

const run = promisify(execFile);

/** Three 2 s shots, hard cuts at 2 s and 4 s, hero = c. */
const edl3 = (over: Partial<Edl["entries"][number]>[] = []): Edl => ({
  entries: [
    { shotId: "a", inSec: 0, outSec: 2, cutIn: "fade_in", cutInSec: 0.5, reason: "a" },
    { shotId: "b", inSec: 0, outSec: 2, cutIn: "hard", reason: "b" },
    { shotId: "c", inSec: 0, outSec: 2, cutIn: "hard", reason: "c" },
  ].map((e, i) => ({ ...e, ...over[i] })),
  fadeOutSec: 0.8,
  look: { heroShotId: "c", grade: "none", grain: 0 },
  plannedSec: 6,
  filmSec: 6,
});
const lim = (over: Partial<Record<string, Partial<SnapLimit>>> = {}) =>
  new Map(["a", "b", "c"].map((id) => [id, { plannedSec: 2, clipSec: 5, ...over[id] } as SnapLimit]));

describe("sound switch", () => {
  it("is off by default; AUDIO_ENABLED=1 or the film param turns it on", () => {
    expect(audioEnabled({})).toBe(false);
    expect(audioEnabled({ AUDIO_ENABLED: "1" })).toBe(true);
    expect(audioEnabled({}, true)).toBe(true);
    expect(audioEnabled({ AUDIO_ENABLED: "1" }, false)).toBe(false);
  });
});

describe("music prompt", () => {
  it("instrumental, the concept's sound idea, the device's tempo and the shots' commonest mood", () => {
    const p = musicPrompt({ concept: { sound: "a slow clock tick under everything.", device: "acceleration" }, shots: [{ id: "s1", spec: { mood: "Tense" } }, { id: "s2", spec: { mood: "tense" } }, { id: "s3", spec: { mood: "hopeful" } }] });
    expect(p.bpm).toBe(112);
    expect(p.caption).toMatch(/^instrumental film score, no vocals/);
    expect(p.caption).toContain("a slow clock tick under everything");
    expect(p.caption.indexOf("tense")).toBeLessThan(p.caption.indexOf("hopeful"));
    expect(musicPrompt(null)).toEqual({ caption: "instrumental film score, no vocals, cinematic, understated, 88 bpm", bpm: 88 });
  });
});

describe("beat-snapped cuts", () => {
  it("each cut moves to the nearest beat within 0.15 s, in whole frames; later cuts are measured after earlier moves", () => {
    const { edl, moves } = snapToBeats(edl3(), [0.5, 2.1, 3.0, 3.95], lim());
    expect(moves.map((m) => [m.shotId, m.frames])).toEqual([["a", 2], ["b", -3]]); // 2.0 -> 2.083 (2 frames), then 4.083 -> 3.958
    const s = entrySpans(edl);
    expect(s[0]!.cutAfter).toBeCloseTo(2 + 2 / 24, 6);
    expect(Math.abs(s[1]!.cutAfter! - 3.95)).toBeLessThanOrEqual(1 / 48 + 1e-9);
    expect(edl.entries[2]!.outSec).toBe(2); // the last shot's end (the film's end) never moves
    expect(edl.entries[0]!.reason).toMatch(/snapped \+0\.083 s to the beat at 2\.100 s/);
  });

  it("never beyond ±0.15 s, never below planned - 0.5 s, never a planned cutSec or past the clip + 0.5 s hold", () => {
    expect(snapToBeats(edl3(), [2.2, 4.2], lim()).moves).toEqual([]); // 0.2 s away
    // shot a planned 2.5 s, shown 2 s: shortening to 1.9 would be < 2.0 floor
    expect(snapToBeats(edl3(), [1.9], lim({ a: { plannedSec: 2.5 } })).moves).toEqual([]);
    expect(snapToBeats(edl3(), [1.9], lim({ a: { plannedSec: 2 } })).moves).toHaveLength(1);
    expect(snapToBeats(edl3(), [2.1], lim({ a: { cutSec: 2 } })).moves).toEqual([]);
    expect(snapToBeats(edl3(), [2.1], lim({ a: { clipSec: 1.5 } })).moves).toEqual([]); // 2.08 > 1.5 + 0.5
  });

  it("keeps the film within ±0.5 s of the plan", () => {
    // every cut wants +0.14 s; the total may drift at most 0.5 s
    const e = edl3();
    e.plannedSec = 5.7;
    const { moves } = snapToBeats(e, [2.14, 4.27], lim()); // the 2nd move would put the film 0.55 s over
    expect(moves).toHaveLength(1);
  });
});

describe("ambience cues (J-cuts)", () => {
  const keys: Record<string, AmbienceKey> = { a: "sea_waves", b: "sea_waves", c: "forest_birds" };
  it("one bed per run of shots in the same place; the next place starts 0.5 s before its cut", () => {
    const cues = ambienceCues(edl3(), (id) => keys[id] ?? null);
    expect(cues).toEqual([
      { key: "sea_waves", startSec: 0, endSec: 4.25, fadeInSec: 0, fadeOutSec: 0.5 },
      { key: "forest_birds", startSec: 4 - JCUT_SEC, endSec: 6, fadeInSec: JCUT_SEC, fadeOutSec: 0 },
    ]);
  });

  it("the end card has no ambience: the bed before it fades under the dissolve", () => {
    const e = edl3();
    e.entries.push({ shotId: "end_card", kind: "end_card", inSec: 0, outSec: 2.5, cutIn: "dissolve", cutInSec: 0.5, reason: "card" });
    const cues = ambienceCues(e, (id) => keys[id] ?? null);
    expect(cues.at(-1)!.key).toBe("forest_birds");
    expect(cues.at(-1)!.endSec).toBeCloseTo(5.75 + 0.25, 6); // the dissolve's middle + the tail
  });
});

describe("music follows the rhythm device", () => {
  it("a silence beat drops the music out, the hero moment ducks it", () => {
    const r = musicGainRanges(edl3([{}, { silence: true }]));
    expect(r).toEqual([
      { startSec: 2, endSec: 4, db: null, why: "silence beat (b)" },
      { startSec: 4, endSec: 6, db: -9, why: "hero moment (c)" },
    ]);
    expect(gainExpr([])).toBe("1");
    expect(gainExpr(r)).toContain("(1-1.0000*");
  });
});

describe("ambience library", () => {
  it("picks the bed from the place's words; weather wins; interiors are rooms", () => {
    expect(ambienceKeyFor({ name: "Rainy alley", description: "a narrow street at night" })).toBe("rain_street");
    expect(ambienceKeyFor({ name: "Sea cliff", description: "grass above the waves" })).toBe("sea_waves");
    expect(ambienceKeyFor({ name: "Salt flat", description: "white crust to the horizon" })).toBe("wind_desert");
    expect(ambienceKeyFor({ name: "Snowy pass", description: "" })).toBe("snow_wind");
    expect(ambienceKeyFor({ name: "Pine forest", description: "" })).toBe("forest_birds");
    expect(ambienceKeyFor({ name: "Old market street", description: "" })).toBe("city_night");
    expect(ambienceKeyFor({ name: "Stone house", description: "a kitchen with a garden window", interior: true })).toBe("room_tone");
    expect(ambienceKeyFor({ name: "Somewhere", description: "" })).toBe("field_wind");
    expect(ambienceKeyFor(null)).toBe("room_tone");
  });

  it("a bed is used only when its file is there AND its CC0 source is recorded; else the fallback", () => {
    const env = { AMBIENCE_DIR: "/amb" };
    expect(resolveAmbience("sea_waves", env, () => false)).toMatchObject({ kind: "pink", reason: expect.stringMatching(/not in/) });
    expect(resolveAmbience("sea_waves", env, () => true)).toMatchObject({ kind: "pink", reason: expect.stringMatching(/no CC0 source/) });
    expect(resolveAmbience("sea_waves", { ...env, AMBIENCE_FALLBACK: "silence" }, () => false).kind).toBe("silence");
    const cleared = AMBIENCE.map((e) => (e.key === "sea_waves" ? { ...e, source: { url: "https://example.org/x", licence: "CC0-1.0" as const, checkedOn: "2026-11-23" } } : e));
    expect(resolveAmbience("sea_waves", env, () => true, cleared)).toEqual({ key: "sea_waves", kind: "file", path: resolve("/amb/sea_waves.flac"), gainDb: -24 });
    // nothing ships cleared: every source is filled by hand
    expect(AMBIENCE.every((e) => e.source === null)).toBe(true);
  });
});

describe("composeAndSnap", () => {
  const composer = (impl: MusicComposer["compose"]): MusicComposer => ({ id: "fake:audio", submit: async () => "x", getStatus: async () => ({ state: "running" }), compose: impl });
  it("asks for the film's length + 1 s at the device's tempo and snaps the cuts", async () => {
    let asked: unknown;
    const r = await composeAndSnap(edl3(), lim(), { plan: { concept: { device: "loop" } }, composer: composer(async (req) => { asked = req; return { bytes: Buffer.from("x"), format: "flac", durationSec: 7, bpm: 90, beats: [2.08, 4.0], downbeats: [], confidence: 3, seconds: {}, cold: false, usd: 0.01 }; }) });
    expect(asked).toMatchObject({ durationSec: 7, bpm: 90 });
    expect(r.snapped.map((m) => m.shotId)).toEqual(["a", "b"]);
    expect(r.record).toMatchObject({ provider: "fake:audio", bpm: 90, beats: 2, usd: 0.01 });
  });

  it("a failed composer keeps the EDL (ambience only); a network drop is rethrown so the job pauses", async () => {
    const e = edl3();
    const r = await composeAndSnap(e, lim(), { plan: null, composer: composer(async () => { throw new Error("model not loaded"); }) });
    expect(r.edl).toBe(e);
    expect(r.record).toEqual({ skipped: "music failed: model not loaded" });
    await expect(composeAndSnap(e, lim(), { plan: null, composer: composer(async () => { throw new NetworkDownError("ENOTFOUND"); }) })).rejects.toBeInstanceOf(NetworkDownError);
    expect((await composeAndSnap(e, lim(), { plan: null, composer: null })).record).toMatchObject({ skipped: expect.stringMatching(/MODAL_AUDIO_URL/) });
  });
});

describe("loudness gain", () => {
  it("to -14 LUFS; the limiter takes at most 6 dB past the -1.5 dBTP headroom; silence gets none", () => {
    expect(loudnessGainDb(-31, -20)).toBe(17);
    expect(loudnessGainDb(-20, -4)).toBe(6); // 3.5 dB into the limiter: lands on -14 LUFS
    expect(loudnessGainDb(-30, -2)).toBe(6.5); // a quiet film with one loud hit: limiting capped at 6 dB, lands at -23.5 LUFS
    expect(loudnessGainDb(-20, -4, { lufs: -14, truePeak: -1.5 }, 0)).toBe(2.5); // no limiting: peak-capped as before
    expect(loudnessGainDb(-Infinity, -Infinity)).toBeNull();
    expect(loudnessGainDb(-80, -60)).toBeNull();
  });
});

describe("mixSound (ffmpeg, lavfi sources)", () => {
  const tmp = async <T>(fn: (dir: string) => Promise<T>) => {
    const dir = await mkdtemp(join(tmpdir(), "fl-sound-test-"));
    try { return await fn(dir); } finally { await rm(dir, { recursive: true, force: true }); }
  };
  const film6 = () => tmp(async (dir) => {
    const f = join(dir, "f.mp4");
    await run("ffmpeg", ["-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", "testsrc=s=160x90:r=24:d=6", "-f", "lavfi", "-i", "anullsrc=r=48000:cl=stereo", "-t", "6", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", f]);
    return readFile(f);
  });
  const music6 = () => tmp(async (dir) => {
    const f = join(dir, "m.flac");
    await run("ffmpeg", ["-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", "sine=f=330:r=48000:d=7", "-ac", "2", f]);
    return readFile(f);
  });
  const windowDb = (film: Buffer, ss: number, t: number) => tmp(async (dir) => {
    const f = join(dir, "x.mp4");
    await writeFile(f, film);
    const { stderr } = await run("ffmpeg", ["-hide_banner", "-ss", String(ss), "-t", String(t), "-i", f, "-af", "volumedetect", "-f", "null", "-"]);
    return Number(/mean_volume:\s+(-?[\d.]+|-inf)/.exec(stderr)?.[1] ?? -Infinity);
  });

  it("music + J-cut ambience, music dropped on the silence beat, normalised to -14 LUFS, picture untouched", async () => {
    const film = await film6();
    const edl = edl3([{}, { silence: true }]);
    const keys: Record<string, AmbienceKey> = { a: "sea_waves", b: "sea_waves", c: "forest_birds" };
    const cues = ambienceCues(edl, (id) => keys[id] ?? null);
    const sources = new Map(cues.map((c) => [c.key, resolveAmbience(c.key, { AMBIENCE_DIR: "/nonexistent" })]));
    const out = await mixSound(film, { music: await music6(), cues, gains: musicGainRanges(edl), sources, fadeInSec: 0.5, fadeOutSec: 0.8 });
    expect(Math.abs(out.lufs - TARGET_LUFS)).toBeLessThanOrEqual(1);
    expect(out.truePeak).toBeLessThanOrEqual(-1);
    const music = await windowDb(out.film, 0.8, 0.8);
    const silence = await windowDb(out.film, 2.6, 0.8);
    expect(music - silence).toBeGreaterThan(20); // only the pink room tone is left under the silence beat
    const probe = await tmp(async (dir) => { const f = join(dir, "o.mp4"); await writeFile(f, out.film); return (await run("ffprobe", ["-v", "error", "-show_entries", "stream=codec_type,codec_name:format=duration", "-of", "json", f])).stdout; });
    const j = JSON.parse(probe) as { streams: { codec_type: string; codec_name: string }[]; format: { duration: string } };
    expect(j.streams.map((s) => s.codec_type).sort()).toEqual(["audio", "video"]);
    expect(Number(j.format.duration)).toBeCloseTo(6, 1);
  }, 60_000);

  it("gap #16: a music bed shorter than the film loops with a crossfade: no music gap at the end", async () => {
    expect(musicLoopsFor(60, 50)).toBe(0);
    expect(musicLoopsFor(60, 75)).toBe(1);
    expect(musicLoopsFor(3.5, 6)).toBe(2);
    expect(musicLoopsFor(2, 6)).toBe(0); // shorter than a crossfade + 1 s: not looped (silence after, as before)
    const film = await film6();
    const short = await tmp(async (dir) => { const f = join(dir, "m.flac"); await run("ffmpeg", ["-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", "sine=f=330:r=48000:d=3.5", "-ac", "2", f]); return readFile(f); });
    const out = await mixSound(film, { music: short, cues: [], gains: [], sources: new Map() });
    expect(out.musicLoops).toBe(2);
    expect(await windowDb(out.film, 5, 0.8)).toBeGreaterThan((await windowDb(out.film, 1, 0.8)) - 3);
  }, 60_000);

  it("ambience only (no music bed) still mixes and normalises; a silent mix is left silent", async () => {
    const film = await film6();
    const edl = edl3();
    const cues = ambienceCues(edl, () => "room_tone");
    const pink = new Map([["room_tone" as AmbienceKey, resolveAmbience("room_tone", { AMBIENCE_DIR: "/nonexistent" })]]);
    const out = await mixSound(film, { cues, gains: [], sources: pink });
    expect(Math.abs(out.lufs - TARGET_LUFS)).toBeLessThanOrEqual(1.5);
    const silent = await mixSound(film, { cues, gains: [], sources: new Map([["room_tone" as AmbienceKey, resolveAmbience("room_tone", { AMBIENCE_DIR: "/x", AMBIENCE_FALLBACK: "silence" })]]) });
    expect(Number.isFinite(silent.lufs) ? silent.lufs : -Infinity).toBeLessThan(-60);
    const m = await tmp(async (dir) => { const f = join(dir, "s.mp4"); await writeFile(f, silent.film); return measureLoudness(f); });
    expect(Number.isFinite(m.lufs) ? m.lufs : -Infinity).toBeLessThan(-60);
  }, 60_000);
});
