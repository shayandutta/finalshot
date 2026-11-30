import { describe, expect, it } from "vitest";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import type { Edl } from "./edl";
import { ACTION_TUNING, HIT_KINDS } from "@frameloop/shared";
import { CONTACT_SOUND, contactCues, dropCuesNearContacts, FILE_TRIM_FADE_SEC, filmSoundSeed, heroDips, HIT_LAYERS, HIT_LIFT_DB, HIT_SYNTH, hitPlacement, musicHitRanges, PRE_PAYOFF_SILENCE_SEC, prePayoffSilence, resolveHit, resolveSfx, seedHash, SFX, sfxCues, synthHit, synthSfx, type HitBankEntry } from "./sfx";
import { filmIntensity, mixSound, musicPrompt, snapToBeats, soundMix, TARGET_LUFS } from "./sound";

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
  it("every sound has a file name and NO source yet: nothing is used until the owner records its CC0 page", () => {
    expect(SFX.map((e) => e.key)).toEqual(["whoosh", "impact", "hit"]);
    expect(SFX.every((e) => e.source === null && /\.flac$/.test(e.file))).toBe(true);
  });
  it("missing file or no recorded source -> an ffmpeg lavfi synth; a cleared file is used", () => {
    expect(resolveSfx("whoosh", 0.4, { SFX_DIR: "/nonexistent" })).toMatchObject({ kind: "synth", reason: expect.stringMatching(/not in/) });
    expect(resolveSfx("impact", 0.6, { SFX_DIR: "/x" }, () => true)).toMatchObject({ kind: "synth", reason: expect.stringMatching(/no CC0 source/) });
    const cleared = SFX.map((e) => ({ ...e, source: { url: "https://example.org/x", licence: "CC0-1.0" as const, checkedOn: "2026-11-23" } }));
    expect(resolveSfx("hit", 1, { SFX_DIR: "/x" }, () => true, cleared)).toEqual({ key: "hit", kind: "file", path: resolve("/x/hit.flac"), gainDb: -15 });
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

/* ---------------------------------------------- action motion item 6 ---------------------------------------------- */

describe("action motion: layered hit cues keyed to contact (pure)", () => {
  // edl4's pre-payoff silence is 5.6-6 s (the cut into the hero shot d)
  const withContacts = (contacts: Edl["contacts"]) => edl4({ contacts });

  it("a whoosh pre-roll ends exactly on the contact; transient + body (+ tail) start on it; layers and level scale with strength", () => {
    const strong = contactCues(withContacts([{ shotId: "a", filmSec: 1.2, strength: 0.8, hit: "punch" }]));
    expect(strong.map((c) => c.layer)).toEqual(["whoosh", "transient", "body", "tail"]);
    const w = strong[0]!;
    const lead = ACTION_TUNING.whooshLeadSec[0] + (ACTION_TUNING.whooshLeadSec[1] - ACTION_TUNING.whooshLeadSec[0]) * 0.8;
    expect(w.startSec).toBeCloseTo(1.2 - lead, 4);
    expect(w.startSec + w.durSec).toBeCloseTo(1.2, 4);
    expect(strong.slice(1).every((c) => c.startSec === 1.2 && c.contactSec === 1.2 && c.kind === "punch")).toBe(true);
    expect(strong.find((c) => c.layer === "tail")!.durSec).toBe(HIT_SYNTH.punch.tailSec);
    // a weak (plan-only) contact: 2 impact layers, quieter, the shortest lead; floored at minStrength
    const weak = contactCues(withContacts([{ shotId: "a", filmSec: 1.2, strength: 0, hit: "punch" }]));
    expect(weak.map((c) => c.layer)).toEqual(["whoosh", "transient", "body"]);
    expect(weak[0]!.durSec).toBeCloseTo(ACTION_TUNING.whooshLeadSec[0] + 0.2 * CONTACT_SOUND.minStrength, 4);
    expect(weak.find((c) => c.layer === "transient")!.gainDb).toBeLessThan(strong.find((c) => c.layer === "transient")!.gainDb);
    // no plan hit kind -> the default bank
    expect(contactCues(withContacts([{ shotId: "a", filmSec: 1.2, strength: 1 }]))[1]!.kind).toBe(CONTACT_SOUND.defaultKind);
  });

  it("the hero hit adds the sub-bass (hero only), sits louder, and gets a music/ambience dip right before it", () => {
    const edl = withContacts([{ shotId: "a", filmSec: 1.2, strength: 1, hit: "kick" }, { shotId: "d", filmSec: 6.8, strength: 1, hit: "crash", hero: true }]);
    const cues = contactCues(edl);
    expect(cues.filter((c) => c.layer === "sub").map((c) => c.shotId)).toEqual(["d"]);
    expect(cues.filter((c) => c.shotId === "d").map((c) => c.layer)).toEqual(["whoosh", "transient", "body", "tail", "sub"]);
    const t = (id: string) => cues.find((c) => c.shotId === id && c.layer === "transient")!.gainDb;
    expect(t("d") - t("a")).toBeCloseTo(CONTACT_SOUND.heroBoostDb, 5);
    expect(heroDips(edl)).toEqual([{ startSec: 6.8 - ACTION_TUNING.silenceBeforeHeroSec, endSec: 6.8, why: "silence before the hero hit (d)" }]);
    // 2-4 impact layers, never more
    const counts = [...new Set(cues.map((c) => c.shotId))].map((id) => cues.filter((c) => c.shotId === id && c.layer !== "whoosh").length);
    expect(counts.every((n) => n >= 2 && n <= 4)).toBe(true);
  });

  it("the contact wins over a camera-peak cue at the same moment (within mergeWindowSec); others are kept", () => {
    // b's crash zoom lands at 3.5 s (whoosh + impact + the music-hit boom); a contact measured at 3.45 s replaces them
    const cues = sfxCues(withContacts([{ shotId: "b", filmSec: 3.45, strength: 0.9, hit: "punch" }]));
    expect(cues.some((c) => Math.abs(c.peakSec - 3.5) < 1e-6)).toBe(false);
    expect(cues.find((c) => /whip pan/.test(c.why))).toBeDefined(); // 0.40 s away: kept
    const far = sfxCues(withContacts([{ shotId: "b", filmSec: 3.5 - CONTACT_SOUND.mergeWindowSec - 0.01, strength: 0.9 }]));
    expect(far.some((c) => c.peakSec === 3.5)).toBe(true);
    expect(dropCuesNearContacts([{ peakSec: 1 }, { peakSec: 2 }], [{ filmSec: 1.1 }])).toEqual([{ peakSec: 2 }]);
  });

  it("films with no contacts are unchanged; a contact inside the pre-payoff silence or past the film gets no sound", () => {
    expect(contactCues(edl4())).toEqual([]);
    expect(heroDips(edl4())).toEqual([]);
    expect(sfxCues(edl4({ contacts: [] }))).toEqual(sfxCues(edl4()));
    expect(contactCues(withContacts([{ shotId: "c", filmSec: 5.8, strength: 1 }, { shotId: "d", filmSec: 9, strength: 1 }]))).toEqual([]);
  });

  it("synth fallback for every layer and kind (no commas inside expressions), and the bank pick is deterministic per seed", () => {
    for (const l of HIT_LAYERS) for (const k of HIT_KINDS) expect(synthHit(l, k, 0.4, 2)).not.toMatch(/\(\s*[^)]*,[^)]*\)/);
    const cue = contactCues(withContacts([{ shotId: "a", filmSec: 1.2, strength: 1, hit: "punch" }])).find((c) => c.layer === "transient")!;
    expect(resolveHit(cue, "s", { SFX_DIR: "/nonexistent" })).toMatchObject({ kind: "synth", reason: "no punch/transient bank" });
    const src = { pack: "Sonniss GDC (test)", licence: "sonniss-gdc" as const, checkedOn: "2026-11-25" };
    const bank: HitBankEntry[] = [
      ...[1, 2, 3].map((i) => ({ kind: "punch" as const, layer: "transient" as const, file: `hits/punch/transient_0${i}.wav`, source: src })),
      { kind: "any", layer: "body", file: "hits/any/body_01.wav", onsetSec: 0.02, gainDb: -2, source: src },
      { kind: "kick", layer: "transient", file: "hits/kick/transient_01.wav", source: null },
    ];
    const pick = (seed: string) => resolveHit(cue, seed, { SFX_DIR: "/x" }, () => true, bank);
    expect(pick("film-1")).toEqual(pick("film-1"));
    const files = new Set(["f1", "f2", "f3", "f4", "f5", "f6", "f7", "f8"].map((s) => (pick(s) as { path: string }).path));
    expect(files.size).toBeGreaterThan(1);
    expect([...files].every((p) => /hits[/\\]punch[/\\]transient_0[123]\.wav$/.test(p))).toBe(true);
    // the body layer falls back to the "any" bank (its gain added to the layer's)
    const body = contactCues(withContacts([{ shotId: "a", filmSec: 1.2, strength: 1, hit: "punch" }])).find((c) => c.layer === "body")!;
    expect(resolveHit(body, "s", { SFX_DIR: "/x" }, () => true, bank)).toMatchObject({ kind: "file", onsetSec: 0.02, gainDb: body.gainDb - 2 });
    // a file with no recorded source, or not on disk, is never used
    const kick = { ...cue, kind: "kick" as const };
    expect(resolveHit(kick, "s", { SFX_DIR: "/x" }, () => true, bank)).toMatchObject({ kind: "synth", reason: "no kick/transient bank" });
    expect(resolveHit(cue, "s", { SFX_DIR: "/x" }, () => false, bank)).toMatchObject({ kind: "synth", reason: expect.stringMatching(/missing or no source/) });
    expect(seedHash("abc")).toBe(seedHash("abc"));
    expect(filmSoundSeed(edl4())).toBe("a|b|c|d");
  });

  it("a bank file starts onsetSec before the contact so its transient lands on it", () => {
    const cues = contactCues(withContacts([{ shotId: "a", filmSec: 1.2, strength: 1, hit: "punch" }]));
    const t = cues.find((c) => c.layer === "transient")!;
    expect(hitPlacement(t, { kind: "file", path: "x", gainDb: 0, onsetSec: 0.03 })).toEqual({ startSec: 1.17, durSec: t.durSec + 0.03, fadeOutSec: FILE_TRIM_FADE_SEC });
    const w = cues.find((c) => c.layer === "whoosh")!;
    expect(hitPlacement(w, { kind: "file", path: "x", gainDb: 0 })).toEqual({ startSec: w.startSec, durSec: w.durSec, fadeOutSec: 0 });
    expect(hitPlacement(w, { kind: "file", path: "x", gainDb: 0, onsetSec: 0.5 })).toMatchObject({ startSec: 0.7, durSec: 0.5 });
    expect(hitPlacement(t, { kind: "synth", lavfi: "x", gainDb: 0, reason: "r" })).toEqual({ startSec: t.startSec, durSec: t.durSec, fadeOutSec: 0 });
  });

  it("beat snapping keeps each contact at its offset inside its own shot", () => {
    const edl = edl4({ contacts: [{ shotId: "a", filmSec: 1.2, strength: 1 }, { shotId: "c", filmSec: 4.8, strength: 1 }] });
    const lim = new Map(["a", "b", "c", "d"].map((id) => [id, { plannedSec: 2, clipSec: 5 }]));
    const { edl: out, moves } = snapToBeats(edl, [2.1], lim);
    expect(moves.map((m) => [m.shotId, m.frames])).toEqual([["a", 2]]);
    expect(out.contacts!.map((c) => c.filmSec)).toEqual([1.2, Math.round((4.8 + 2 / 24) * 1e4) / 1e4]);
    expect(edl.contacts![1]!.filmSec).toBe(4.8); // the input is not mutated
    expect(snapToBeats(edl4(), [2.1], lim).edl.contacts).toBeUndefined();
  });
});

describe("action motion: the hit in the real mix (ffmpeg, synth layers, no files)", () => {
  const pcm = async (film: Buffer) => {
    const dir = await mkdtemp(join(tmpdir(), "fl-hit-test-"));
    try {
      const f = join(dir, "x.mp4");
      await writeFile(f, film);
      const { stdout } = await run("ffmpeg", ["-hide_banner", "-loglevel", "error", "-i", f, "-map", "0:a", "-ac", "1", "-ar", "48000", "-f", "f32le", "pipe:1"], { encoding: "buffer", maxBuffer: 1 << 26 });
      const b = Buffer.from(stdout);
      return new Float32Array(b.buffer, b.byteOffset, Math.floor(b.length / 4));
    } finally { await rm(dir, { recursive: true, force: true }); }
  };
  const silentFilm = async () => {
    const dir = await mkdtemp(join(tmpdir(), "fl-hit-film-"));
    try {
      const f = join(dir, "f.mp4");
      await run("ffmpeg", ["-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", "testsrc=s=160x90:r=24:d=8", "-f", "lavfi", "-i", "anullsrc=r=48000:cl=stereo", "-t", "8", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", f]);
      return await readFile(f);
    } finally { await rm(dir, { recursive: true, force: true }); }
  };
  const rmsOf = (a: Float32Array) => (s: number, e: number) => {
    const i0 = Math.round(s * 48000), i1 = Math.round(e * 48000);
    let x = 0;
    for (let i = i0; i < i1; i++) x += a[i]! ** 2;
    return Math.sqrt(x / (i1 - i0));
  };

  it("the transient lands on the contact frame (5.0 s = frame 120 at 24 fps); the whoosh leads into it", async () => {
    const edl = edl4({ look: { heroShotId: "a", grade: "none", grain: 0 }, peaks: [], contacts: [{ shotId: "c", filmSec: 5, strength: 1, hit: "punch", hero: true }] });
    const out = await soundMix(await silentFilm(), edl, { plan: { shots: [] }, keyOf: () => null, env: { SFX_DIR: "/nonexistent", AMBIENCE_DIR: "/nonexistent" } });
    expect(out.hits!.map((h) => h.key)).toEqual(["whoosh:punch", "transient:punch", "body:punch", "tail:punch", "sub:punch"]);
    expect(out.hits!.every((h) => h.from.startsWith("synth"))).toBe(true);
    const a = await pcm(out.film);
    let peak = 4 * 48000;
    for (let i = 4 * 48000; i < 6 * 48000; i++) if (Math.abs(a[i]!) > Math.abs(a[peak]!)) peak = i;
    const max = Math.abs(a[peak]!);
    expect(peak / 48000).toBeGreaterThanOrEqual(5 - 0.005);
    expect(peak / 48000).toBeLessThan(5 + 1 / 24); // inside the contact frame
    // the onset: the first sample above half the peak is on the contact (within 5 ms; the whoosh before it stays below)
    let onset = 4 * 48000;
    while (Math.abs(a[onset]!) < max / 2) onset++;
    expect(Math.abs(onset / 48000 - 5)).toBeLessThan(0.005);
    // the whoosh is audible in its lead-in; the film is silent before the first cue (edl4's crash zoom from ~3.3 s)
    const rms = rmsOf(a);
    expect(rms(4.8, 4.99)).toBeGreaterThan(0.01);
    expect(rms(1, 2.5)).toBeLessThan(1e-4);
    // a lone hit in a silent film is peak-limited (true peak <= -1.5 dBTP), not pushed to -14 LUFS
    expect(out.truePeak).toBeLessThanOrEqual(-1);
  }, 60_000);

  it("the music drops out for the beat before the hero hit and is back on it", async () => {
    const dir = await mkdtemp(join(tmpdir(), "fl-hit-music-"));
    try {
      const m = join(dir, "m.flac");
      await run("ffmpeg", ["-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", "sine=f=330:r=48000:d=9", "-ac", "2", m]);
      const out = await mixSound(await silentFilm(), { music: await readFile(m), cues: [], gains: [], sources: new Map(), dips: [{ startSec: 4.75, endSec: 5 }] });
      const rms = rmsOf(await pcm(out.film));
      expect(rms(4.8, 4.97)).toBeLessThan(rms(2, 4) / 30); // > 29 dB down
      expect(rms(5.05, 5.5)).toBeGreaterThan(rms(2, 4) * 0.8);
    } finally { await rm(dir, { recursive: true, force: true }); }
  }, 60_000);
});
