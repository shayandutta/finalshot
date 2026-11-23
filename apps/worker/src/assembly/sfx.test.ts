import { describe, expect, it } from "vitest";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import type { Edl } from "./edl";
import { HIT_LIFT_DB, musicHitRanges, PRE_PAYOFF_SILENCE_SEC, prePayoffSilence, resolveSfx, SFX, sfxCues, synthSfx } from "./sfx";
import { filmIntensity, mixSound, musicPrompt, soundMix, TARGET_LUFS } from "./sound";

const run = promisify(execFile);

/** Four 2 s shots: a hard cut, a whip pan into c (0.3 s overlap), a hard cut into the payoff d; b crash-zooms in. */
const edl4 = (over: Partial<Edl> = {}): Edl => ({
  entries: [
    { shotId: "a", inSec: 0, outSec: 2, cutIn: "fade_in", cutInSec: 0.5, reason: "a" },
    { shotId: "b", inSec: 0, outSec: 2, cutIn: "hard", reason: "b", camera: { kind: "crash_zoom_in", startSec: 1.2, endSec: 1.5, peakSec: 1.5 } },
    { shotId: "c", inSec: 0, outSec: 2.3, cutIn: "whip_pan", cutInSec: 0.3, reason: "c" },
    { shotId: "d", inSec: 0, outSec: 2, cutIn: "hard", reason: "d" },
  ],
  fadeOutSec: 0.8,
  look: { heroShotId: "d", grade: "none", grain: 0 },
  plannedSec: 8, filmSec: 8,
  peaks: [{ shotId: "b", move: "crash_zoom_in", filmSec: 3.5 }],
  ...over,
});

describe("C6 SFX manifest (CC0, no downloads)", () => {
  it("every sound has a file name and NO source yet: nothing is used until Shayan records its CC0 page", () => {
    expect(SFX.map((e) => e.key)).toEqual(["whoosh", "impact", "hit"]);
    expect(SFX.every((e) => e.source === null && /\.flac$/.test(e.file))).toBe(true);
  });
  it("missing file or no recorded source -> an ffmpeg lavfi synth; a cleared file is used", () => {
    expect(resolveSfx("whoosh", 0.4, { SFX_DIR: "/nonexistent" })).toMatchObject({ kind: "synth", reason: expect.stringMatching(/not in/) });
    expect(resolveSfx("impact", 0.6, { SFX_DIR: "/x" }, () => true)).toMatchObject({ kind: "synth", reason: expect.stringMatching(/no CC0 source/) });
    const cleared = SFX.map((e) => ({ ...e, source: { url: "https://example.org/x", licence: "CC0-1.0" as const, checkedOn: "2026-11-23" } }));
    expect(resolveSfx("hit", 1, { SFX_DIR: "/x" }, () => true, cleared)).toEqual({ key: "hit", kind: "file", path: "/x/hit.flac", gainDb: -15 });
    for (const k of ["whoosh", "impact", "hit"] as const) expect(synthSfx(k, 0.5)).not.toMatch(/\(\s*[^)]*,[^)]*\)/); // no commas inside expressions
  });
});

describe("C6 cues: whooshes, impacts, music hits, the pre-payoff silence", () => {
  it("whoosh into the whip pan (peak on the cut) and into the crash zoom (peak where it lands) + an impact on the landing", () => {
    const cues = sfxCues(edl4());
    const whip = cues.find((c) => /whip pan/.test(c.why))!;
    // b ends at 4 s; the whip overlaps 7 frames (0.3 s at 24 fps): the cut is the middle of the overlap, 4 - 3.5/24
    expect(whip.key).toBe("whoosh");
    expect(whip.peakSec).toBeCloseTo(4 - 3.5 / 24, 3);
    expect(whip.startSec).toBeCloseTo(whip.peakSec - 0.3 * 0.7, 3);
    expect(cues.find((c) => /crash zoom in on b/.test(c.why))).toMatchObject({ key: "whoosh", peakSec: 3.5 });
    expect(cues.find((c) => c.key === "impact" && /lands/.test(c.why))).toMatchObject({ peakSec: 3.5 });
    // the music hit on the same peak is the same boom: kept once
    expect(cues.filter((c) => c.key !== "whoosh" && c.peakSec === 3.5)).toHaveLength(1);
  });
  it("push-through cut gets a whoosh; an action that lands gets an impact on its cut", () => {
    const cues = sfxCues(edl4({ peaks: [] }), [{ id: "a", spec: { transitionOut: "push_through" } }, { id: "c", action: "The cat jumps and lands on the wall." }]);
    expect(cues.find((c) => /push-through out of a/.test(c.why))).toMatchObject({ key: "whoosh", peakSec: 2 });
    // c's cut into d is inside the pre-payoff silence: dropped (the silence wins)
    expect(cues.some((c) => /lands \/ stops \(c\)/.test(c.why))).toBe(false);
    const noPayoff = sfxCues(edl4({ peaks: [], look: { heroShotId: "a", grade: "none", grain: 0 } }), [{ id: "c", action: "The cat lands on the wall." }]);
    expect(noPayoff.find((c) => /lands \/ stops \(c\)/.test(c.why))).toMatchObject({ key: "impact" });
  });
  it("silence right before the payoff entry; none when the payoff opens the film", () => {
    const s = prePayoffSilence(edl4())!;
    expect(s.endSec).toBeCloseTo(6, 3); // c runs 89/24 .. 6 s, a hard cut into the payoff d at 6 s
    expect(s.endSec - s.startSec).toBeCloseTo(PRE_PAYOFF_SILENCE_SEC, 3);
    expect(prePayoffSilence(edl4({ look: { heroShotId: "a", grade: "none", grain: 0 } }))).toBeNull();
  });
  it("music hits lift the bed around each big-move peak", () => {
    expect(musicHitRanges(edl4())).toEqual([{ startSec: 3.35, endSec: 3.85, db: HIT_LIFT_DB, why: "music hit (b crash_zoom_in)" }]);
    expect(musicHitRanges(edl4({ peaks: undefined }))).toEqual([]);
  });
});

describe("C6 music prompt: the concept's sound idea + the film's intensity", () => {
  it("the sound idea leads; any fast shot = driving + faster tempo; all calm = sparse + slower", () => {
    const p = musicPrompt({ concept: { sound: "a heartbeat that speeds up.", device: "acceleration" }, shots: [{ id: "s1", spec: { intensity: "calm" } }, { id: "s2", spec: { intensity: "fast" } }] });
    expect(p.caption).toMatch(/^instrumental film score, no vocals, a heartbeat that speeds up, driving pulse that builds, high energy/);
    expect(p.bpm).toBe(124);
    expect(musicPrompt({ shots: [{ id: "s1", spec: { intensity: "calm" } }] })).toEqual({ caption: "instrumental film score, no vocals, cinematic, understated, sparse and gentle, long sustained notes, 82 bpm", bpm: 82 });
    expect(filmIntensity({ shots: [{ id: "a", spec: { intensity: "brisk" } }, { id: "b", spec: { intensity: "calm" } }] })).toBe("brisk");
    expect(filmIntensity({ shots: [{ id: "a" }] })).toBeUndefined();
  });
});

describe("C6 mix (ffmpeg, lavfi only: works offline with no SFX files)", () => {
  const tmp = async <T>(fn: (dir: string) => Promise<T>) => {
    const dir = await mkdtemp(join(tmpdir(), "fl-sfx-test-"));
    try { return await fn(dir); } finally { await rm(dir, { recursive: true, force: true }); }
  };
  const film8 = () => tmp(async (dir) => {
    const f = join(dir, "f.mp4");
    await run("ffmpeg", ["-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", "testsrc=s=160x90:r=24:d=8", "-f", "lavfi", "-i", "anullsrc=r=48000:cl=stereo", "-t", "8", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", f]);
    return readFile(f);
  });
  const music = () => tmp(async (dir) => {
    const f = join(dir, "m.flac");
    await run("ffmpeg", ["-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", "sine=f=330:r=48000:d=9", "-ac", "2", f]);
    return readFile(f);
  });
  const windowDb = (film: Buffer, ss: number, t: number) => tmp(async (dir) => {
    const f = join(dir, "x.mp4");
    await writeFile(f, film);
    const { stderr } = await run("ffmpeg", ["-hide_banner", "-ss", String(ss), "-t", String(t), "-i", f, "-af", "volumedetect", "-f", "null", "-"]);
    return Number(/mean_volume:\s+(-?[\d.]+|-inf)/.exec(stderr)?.[1] ?? -Infinity);
  });

  it("synth whoosh/impact/hit render; the pre-payoff window is silent; loudness still -14 LUFS", async () => {
    const film = await film8();
    const edl = edl4();
    const out = await soundMix(film, edl, { music: { bytes: await music(), beats: [], bpm: 88, usd: 0 } as never, plan: { shots: [] }, keyOf: () => "room_tone", env: { SFX_DIR: "/nonexistent", AMBIENCE_DIR: "/nonexistent" } });
    expect(out.sfx.map((s) => s.key).sort()).toEqual(["impact", "whoosh", "whoosh"]);
    expect(out.sfx.every((s) => s.from.startsWith("synth"))).toBe(true);
    expect(Math.abs(out.lufs - TARGET_LUFS)).toBeLessThanOrEqual(1.5);
    const quiet = await windowDb(out.film, out.silence!.startSec + 0.1, 0.2);
    const loud = await windowDb(out.film, 1, 0.5);
    expect(loud - quiet).toBeGreaterThan(30);
  }, 60_000);

  it("a synth impact is clearly audible on a silent film at its moment, and nothing before it", async () => {
    const film = await film8();
    const impact = resolveSfx("impact", 0.6, { SFX_DIR: "/nonexistent" });
    const out = await mixSound(film, { cues: [], gains: [], sources: new Map(), sfx: [{ cue: { key: "impact", startSec: 5, durSec: 0.6, peakSec: 5, why: "t" }, source: impact }] });
    expect(await windowDb(out.film, 5, 0.3)).toBeGreaterThan(-40);
    expect(await windowDb(out.film, 1, 2)).toBeLessThan(-70);
  }, 60_000);

  it("a music hit lifts the bed by ~3 dB at the peak (positive gain in the volume expression)", async () => {
    const film = await film8();
    const out = await mixSound(film, { music: await music(), cues: [], gains: [{ startSec: 4, endSec: 6, db: HIT_LIFT_DB, why: "hit" }], sources: new Map() });
    const lift = (await windowDb(out.film, 4.5, 1)) - (await windowDb(out.film, 1, 1));
    expect(lift).toBeGreaterThan(2.5);
    expect(lift).toBeLessThan(3.5);
  }, 60_000);
});
