import { NetworkDownError, type MusicComposer, type MusicResult } from "@frameloop/providers";
import { CONCEPT_DEVICES, type ConceptDevice } from "@frameloop/shared";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import type { Logger } from "pino";
import { PINK_NOISE, resolveAmbience, type AmbienceKey, type AmbienceSource } from "./ambience";
import { entryFrames, FILM_FPS, MAX_HOLD_SEC, PACING_FLOOR_SEC, TOTAL_TOLERANCE_SEC, type Edl } from "./edl";
import { existsSync } from "node:fs";
import { loadSfxLibrary, withAccents } from "./sfxLibrary";
import { CONTACT_SOUND, HIT_BANK, contactCues, filmSoundSeed, heroDips, hitPlacement, musicHitRanges, prePayoffSilence, resolveHit, resolveSfx, sfxCues, type HitCue, type HitSource, type SfxCue, type SfxSource } from "./sfx";

const run = promisify(execFile);

/**
 * Part 5 sound (docs/SOUND.md): after the edit, a music bed (ACE-Step on Modal, as long as the film) with its beats,
 * the cuts snapped to the beat where the plan allows, one CC0 ambience bed per place with J-cuts, the music ducked
 * under the hero moment and dropped out on silence beats, the whole mix normalised to -14 LUFS
 * (ebur128 measure + one linear gain, true peak <= -1.5 dBTP). OFF by default:
 * AUDIO_ENABLED=1 turns it on for every film, a film's params.audio = true / false overrides.
 */
export function audioEnabled(env: NodeJS.ProcessEnv, filmParam?: boolean): boolean {
  if (filmParam === false) return false;
  return filmParam === true || env.AUDIO_ENABLED === "1";
}

/** Cuts move to the nearest beat only within this window ... */
export const SNAP_WINDOW_SEC = 0.15;
/** ... the incoming place's ambience starts this long before the cut (J-cut) and fades in over it ... */
export const JCUT_SEC = 0.5;
/** ... and the outgoing one runs this long past the cut, fading out over AMB_FADE_SEC. */
export const AMB_TAIL_SEC = 0.25;
export const AMB_FADE_SEC = 0.5;
/** Music: the bed's level under the film, the duck under the hero moment, the ramp into a duck or a drop-out. */
export const MUSIC_GAIN_DB = -6;
export const DUCK_DB = -9;
export const MUSIC_RAMP_SEC = 0.25;
/** Loudness target (streaming platforms): integrated -14 LUFS, true peak -1.5 dBTP. */
export const TARGET_LUFS = -14;
export const TARGET_TP = -1.5;

/** The concept's rhythm device sets the tempo and the feel of the bed (NOT MEASURED against listeners). */
export const DEVICE_MUSIC: Record<ConceptDevice, { bpm: number; feel: string }> = {
  acceleration: { bpm: 112, feel: "driving pulse that builds" },
  loop: { bpm: 90, feel: "circular repeating motif" },
  reversal: { bpm: 84, feel: "restrained, then turning" },
  cross_cut: { bpm: 100, feel: "alternating call and response" },
  one_take_illusion: { bpm: 80, feel: "continuous, flowing" },
  scale_shift: { bpm: 76, feel: "spacious, swelling" },
};
const DEFAULT_MUSIC = { bpm: 88, feel: "cinematic, understated" };

/** What the music prompt reads from the plan: the concept's sound idea + device, the shots' moods. */
export interface SoundPlan {
  concept?: { sound?: string; device?: string } | null;
  shots?: { id: string; locationId?: string | null; action?: string; spec?: { mood?: string; intensity?: string; transitionOut?: string; action?: string } }[];
  locations?: { id: string; name?: string; description?: string; interior?: boolean }[];
  /** WORKFLOWS_PLAN §4e-2: the voice lane's timed lines (film timeline); with a voice track they drive the speech duck */
  dialogue?: { startSec: number; endSec: number }[];
}

/**
 * C6: the film's intensity (the shots' C7 action intensity) sets the bed's energy and nudges the tempo: any FAST shot
 * = driving with hits; mostly brisk = steady momentum; all calm = sparse. NOT MEASURED against listeners.
 */
export const INTENSITY_MUSIC: Record<"calm" | "brisk" | "fast", { words: string; bpmShift: number }> = {
  calm: { words: "sparse and gentle, long sustained notes", bpmShift: -6 },
  brisk: { words: "steady forward momentum, light percussion", bpmShift: 0 },
  fast: { words: "high energy, driving percussion, builds to accented hits", bpmShift: 12 },
};
export function filmIntensity(plan: SoundPlan | null | undefined): "calm" | "brisk" | "fast" | undefined {
  const all = (plan?.shots ?? []).map((s) => s.spec?.intensity).filter((x): x is "calm" | "brisk" | "fast" => x === "calm" || x === "brisk" || x === "fast");
  if (!all.length) return undefined;
  if (all.includes("fast")) return "fast";
  return all.filter((x) => x === "brisk").length * 2 >= all.length ? "brisk" : "calm";
}

/**
 * The ACE-Step caption + tempo for the film. Always instrumental, no vocals. C6: built from the concept's sound idea
 * first (it leads the caption), then the device's feel, the film's intensity and the commonest moods. Pure.
 */
export function musicPrompt(plan: SoundPlan | null | undefined): { caption: string; bpm: number } {
  const device = plan?.concept?.device;
  const m = device && (CONCEPT_DEVICES as readonly string[]).includes(device) ? DEVICE_MUSIC[device as ConceptDevice] : DEFAULT_MUSIC;
  const moods = new Map<string, number>();
  for (const s of plan?.shots ?? []) { const k = s.spec?.mood?.trim().toLowerCase(); if (k) moods.set(k, (moods.get(k) ?? 0) + 1); }
  const mood = [...moods.entries()].sort((a, b) => b[1] - a[1]).slice(0, 2).map(([k]) => k).join(", ");
  const level = filmIntensity(plan);
  const bpm = Math.min(140, Math.max(60, m.bpm + (level ? INTENSITY_MUSIC[level].bpmShift : 0)));
  const parts = ["instrumental film score, no vocals", plan?.concept?.sound?.trim().replace(/\.$/, ""), m.feel, level ? INTENSITY_MUSIC[level].words : "", mood, `${bpm} bpm`].filter(Boolean);
  return { caption: parts.join(", ").slice(0, 500), bpm };
}

/** Each entry's span on the film timeline (seconds) and the cut moment into the next (the middle of an overlap). */
export function entrySpans(edl: Edl): { start: number; end: number; cutAfter?: number }[] {
  const { frames, overlap } = entryFrames(edl);
  const out: { start: number; end: number; cutAfter?: number }[] = [];
  let start = 0;
  for (let i = 0; i < frames.length; i++) {
    const end = start + frames[i]!;
    const ovNext = overlap[i + 1] ?? 0;
    out.push({ start: start / FILM_FPS, end: end / FILM_FPS, ...(i < frames.length - 1 ? { cutAfter: (end - ovNext / 2) / FILM_FPS } : {}) });
    start = end - ovNext;
  }
  return out;
}

export interface SnapLimit {
  plannedSec: number;
  /** the clip's own length (source seconds): the cut may hold its last frame for MAX_HOLD_SEC past it */
  clipSec: number;
  /** a planned on-screen length (a flash burst): never snapped */
  cutSec?: number;
}
export interface SnapMove { shotId: string; fromSec: number; toSec: number; frames: number }

/**
 * Beat-snapped cuts: each cut that ends a shot moves to the nearest beat when one lies within ±0.15 s, in whole film
 * frames, by lengthening or shortening the outgoing shot. Never: below its planned length - 0.5 s (pacing floor),
 * past its clip + the 0.5 s hold, a planned cutSec, a structure entry (cold open / bridge / end card), the film's
 * last cut, or a film total outside ±0.5 s of the plan. Earlier moves shift later cuts; each cut is snapped in order.
 */
export function snapToBeats(edl: Edl, beats: number[], limits: Map<string, SnapLimit>, windowSec = SNAP_WINDOW_SEC): { edl: Edl; moves: SnapMove[] } {
  const out: Edl = { ...edl, entries: edl.entries.map((e) => ({ ...e })) };
  const moves: SnapMove[] = [];
  if (!beats.length) return { edl: out, moves };
  const planned = edl.plannedSec;
  for (let i = 0; i < out.entries.length - 1; i++) {
    const e = out.entries[i]!;
    const lim = limits.get(e.shotId);
    if (e.kind || !lim || lim.cutSec !== undefined) continue;
    const cut = entrySpans(out)[i]!.cutAfter!;
    const beat = beats.reduce((b, x) => (Math.abs(x - cut) < Math.abs(b - cut) ? x : b), beats[0]!);
    const df = Math.round((beat - cut) * FILM_FPS);
    if (Math.abs(beat - cut) > windowSec + 1e-9 || df === 0) continue;
    const speed = e.speed ?? 1;
    const { frames, total } = entryFrames(out);
    const screen = (frames[i]! + df) / FILM_FPS;
    if (screen < lim.plannedSec - PACING_FLOOR_SEC - 1e-6) continue;
    const outSec = e.inSec + screen * speed;
    if (outSec > lim.clipSec + MAX_HOLD_SEC * speed + 1e-6) continue;
    if (planned !== undefined && Math.abs((total + df) / FILM_FPS - planned) > TOTAL_TOLERANCE_SEC + 1e-6) continue;
    e.outSec = Math.round(outSec * 1e4) / 1e4;
    e.reason = `${e.reason}; cut snapped ${df > 0 ? "+" : ""}${(df / FILM_FPS).toFixed(3)} s to the beat at ${beat.toFixed(3)} s`;
    moves.push({ shotId: e.shotId, fromSec: Math.round(cut * 1e3) / 1e3, toSec: beat, frames: df });
  }
  if (moves.length) {
    out.filmSec = entryFrames(out).total / FILM_FPS;
    if (edl.contacts?.length) out.contacts = shiftContacts(edl, out);
  }
  return { edl: out, moves };
}

/**
 * Action motion: a re-timed cut moves every later shot, so each contact keeps its offset inside its own entry (found
 * by shot id in the old cut; a contact matching no entry stays put). Pure.
 */
export function shiftContacts(before: Edl, after: Edl): NonNullable<Edl["contacts"]> {
  const a = entrySpans(before), b = entrySpans(after);
  return (before.contacts ?? []).map((c) => {
    let i = before.entries.findIndex((e, k) => !e.kind && e.shotId === c.shotId && c.filmSec >= a[k]!.start - 1e-6 && c.filmSec <= a[k]!.end + 1e-6);
    if (i < 0) i = before.entries.findIndex((e) => !e.kind && e.shotId === c.shotId);
    if (i < 0 || !b[i]) return { ...c };
    return { ...c, filmSec: Math.round((b[i]!.start + (c.filmSec - a[i]!.start)) * 1e4) / 1e4 };
  });
}

export interface AmbienceCue { key: AmbienceKey; startSec: number; endSec: number; fadeInSec: number; fadeOutSec: number }

/**
 * One ambience bed per run of entries in the same place, on the film timeline. J-cut: the next place's bed starts
 * JCUT_SEC before the cut and is fully up at it; the outgoing bed runs AMB_TAIL_SEC past the cut while it fades. The
 * end card has none (the outgoing bed fades out under its dissolve). `keyOf` maps a shot id to its place's bed. Pure.
 */
export function ambienceCues(edl: Edl, keyOf: (shotId: string) => AmbienceKey | null): AmbienceCue[] {
  const spans = entrySpans(edl);
  const T = spans.at(-1)?.end ?? 0;
  // a bridge's id is "a>b": it keeps the shot before it
  const key = (i: number): AmbienceKey | null => { const e = edl.entries[i]!; return e.kind === "end_card" ? null : keyOf(e.kind === "bridge" ? e.shotId.split(">")[0]! : e.shotId); };
  const runs: { key: AmbienceKey; first: number; last: number }[] = [];
  for (let i = 0; i < edl.entries.length; i++) {
    const k = key(i);
    if (!k) continue;
    const prev = runs.at(-1);
    if (prev && prev.key === k && prev.last === i - 1) prev.last = i;
    else runs.push({ key: k, first: i, last: i });
  }
  return runs.map((r) => {
    const startCut = r.first === 0 ? 0 : spans[r.first - 1]!.cutAfter!;
    const endCut = r.last === edl.entries.length - 1 ? T : spans[r.last]!.cutAfter!;
    const startSec = Math.max(0, startCut - (r.first === 0 ? 0 : JCUT_SEC));
    const endSec = Math.min(T, endCut + (endCut < T ? AMB_TAIL_SEC : 0));
    const round = (v: number) => Math.round(v * 1e4) / 1e4;
    return { key: r.key, startSec: round(startSec), endSec: round(endSec), fadeInSec: r.first === 0 ? 0 : JCUT_SEC, fadeOutSec: endCut < T ? Math.min(AMB_FADE_SEC, endSec - startSec) : 0 };
  });
}

export interface GainRange { startSec: number; endSec: number; db: number | null; why: string }

/**
 * The rhythm device drives the music: a silence beat drops the music out (db null) for that entry, the hero entry
 * (the payoff, the film's one key moment) ducks it by DUCK_DB. Ranges are on the film timeline. Pure.
 */
export function musicGainRanges(edl: Edl): GainRange[] {
  const spans = entrySpans(edl);
  const out: GainRange[] = [];
  edl.entries.forEach((e, i) => {
    const s = spans[i]!;
    // the shot's own part (inside any overlap with its neighbours)
    const a = i === 0 ? s.start : spans[i - 1]!.cutAfter!, b = s.cutAfter ?? s.end;
    if (e.silence) out.push({ startSec: a, endSec: b, db: null, why: `silence beat (${e.shotId})` });
    else if (!e.kind && e.shotId === edl.look.heroShotId) out.push({ startSec: a, endSec: b, db: DUCK_DB, why: `hero moment (${e.shotId})` });
  });
  return out;
}

/** ffmpeg volume expression (linear factor, eval=frame) for the ranges, with MUSIC_RAMP_SEC ramps in and out. Pure. */
export function gainExpr(ranges: GainRange[], ramp = MUSIC_RAMP_SEC): string {
  if (!ranges.length) return "1";
  const f = (v: number) => v.toFixed(4);
  return ranges.map((r) => {
    const g = r.db === null ? 0 : 10 ** (r.db / 20);
    // depth 0..1: ramps up over [a - ramp, a], holds, ramps down over [b, b + ramp]
    const depth = `min(clip((t-${f(r.startSec - ramp)})/${f(ramp)}\\,0\\,1)\\,clip((${f(r.endSec + ramp)}-t)/${f(ramp)}\\,0\\,1))`;
    return `(1-${f(1 - g)}*${depth})`;
  }).join("*");
}

export interface MixInput {
  /** the music bed (any ffmpeg-readable format), or none (ambience only) */
  music?: Buffer;
  cues: AmbienceCue[];
  gains: GainRange[];
  /** resolved bed per key (CC0 file or fallback) */
  sources: Map<AmbienceKey, AmbienceSource>;
  fadeInSec?: number;
  fadeOutSec?: number;
  /** C6: SFX accents (whooshes, impacts, music hits), each with its resolved source (CC0 file or lavfi synth) */
  sfx?: { cue: SfxCue; source: SfxSource }[];
  /** C6: the whole mix goes silent here (just before the payoff beat) */
  silence?: { startSec: number; endSec: number } | null;
  /** action motion: the layered hit of every contact (whoosh pre-roll + impact stack), each with its bank file or synth */
  hits?: { cue: HitCue; source: HitSource }[];
  /** action motion: music and ambience go silent here (just before a hero hit); the hits and the clip sound stay */
  dips?: { startSec: number; endSec: number }[];
  /**
   * WORKFLOWS_PLAN §4e-2: the ONE voice track (the user's recording, or their real world-A clip's audio), laid once and
   * unbroken from the film's start (offsetSec into the recording). With it the clips' own audio is muted and the music
   * ducks under the voice; ambience still crossfades at the switch underneath. The voice stays dry and constant.
   */
  voice?: { audio: Buffer; offsetSec?: number; gainDb?: number };
  /**
   * VO lane ducking: the voice lane's lines (film timeline, merged). With them the music and the ambience duck by level
   * automation that is fully down when the first word starts (a look-ahead a sidechain cannot do); without them (a voice
   * track with no timed lines) both duck by sidechain from the voice.
   */
  speech?: GainRange[];
}
/** The music under a voice: a sidechain duck (fast attack, slow release) so words stay clear over the bed. */
export const VOICE_DUCK = { threshold: 0.03, ratio: 6, attackMs: 20, releaseMs: 400 } as const;
/** The ambience under a voice (no timed lines): a gentler sidechain duck, so the place stays audible. TUNING. */
export const AMB_VOICE_DUCK = { threshold: 0.03, ratio: 3, attackMs: 20, releaseMs: 500 } as const;
/**
 * VO lane ducking by level (timed lines): music -10 dB, ambience -6 dB under speech, ramping down over the 0.15 s
 * before the first word and back up 0.15 s after the last; lines closer than 0.4 s share one duck (no pumping between
 * words). Every number is TUNING, NOT MEASURED (by ear).
 */
export const SPEECH_DUCK = { musicDb: -10, ambienceDb: -6, rampSec: 0.15, mergeGapSec: 0.4 } as const;

/** The duck ranges under the voice lane's lines (merged across short gaps), for the music (or, with db, any bed). Pure. */
export function speechDuckRanges(lines: readonly { startSec: number; endSec: number }[], db: number = SPEECH_DUCK.musicDb): GainRange[] {
  const sorted = lines.filter((l) => l.endSec > l.startSec).map((l) => ({ startSec: l.startSec, endSec: l.endSec })).sort((a, b) => a.startSec - b.startSec);
  const out: { startSec: number; endSec: number }[] = [];
  for (const l of sorted) {
    const prev = out.at(-1);
    if (prev && l.startSec - prev.endSec < SPEECH_DUCK.mergeGapSec) prev.endSec = Math.max(prev.endSec, l.endSec);
    else out.push({ ...l });
  }
  // gainExpr ramps over [start - ramp, start]: the duck is fully down when the first word starts
  return out.map((r) => ({ ...r, db, why: "speech" }));
}
/** Gap #16: a music bed shorter than the film loops, each repeat crossfaded over this long (s; TUNING). */
export const MUSIC_LOOP_XFADE_SEC = 2;
/** How many extra copies of a `bedSec` bed cover a `filmSec` film with crossfaded loops (0 = it already covers it). Pure. */
export function musicLoopsFor(bedSec: number, filmSec: number, xfade = MUSIC_LOOP_XFADE_SEC): number {
  if (!(bedSec > xfade + 1) || bedSec >= filmSec - 0.05) return 0;
  return Math.min(8, Math.ceil((filmSec - bedSec) / (bedSec - xfade)));
}
/** The pre-payoff silence ramps in and out this fast (a breath, not a click). */
export const SILENCE_RAMP_SEC = 0.06;

/**
 * Gap #16 (measured on a rendered test film, filmLoudness.test.ts): a plain gain capped by the true peak left a film
 * with one hit transient 5.5 LU under -14 LUFS (-19.5 LUFS), and the AAC encode then put its true peak 0.3 dB over the
 * ceiling (-1.2 dBTP). Now the gain goes to the target and a look-ahead limiter, run 4x oversampled (so it sees the
 * inter-sample peaks) LIMITER_MARGIN_DB under the ceiling, holds the transients; at most MAX_LIMIT_DB of limiting
 * (a nearly silent film with one loud hit stays under the target rather than being crushed). After the encode the true
 * peak is measured again and one trim takes off any overshoot. Margins are TUNING (measured on lavfi test films only).
 */
export const MAX_LIMIT_DB = 6;
export const LIMITER_MARGIN_DB = 1;
/** The final trim lands this far under the ceiling (the AAC encode moves the true peak by a few tenths of a dB). */
export const TRIM_MARGIN_DB = 0.2;

/** The one gain (dB) that takes a mix to TARGET_LUFS, at most MAX_LIMIT_DB past its true-peak headroom; null = silent. Pure. */
export function loudnessGainDb(lufs: number, truePeak: number, target: { lufs: number; truePeak: number } = { lufs: TARGET_LUFS, truePeak: TARGET_TP }, maxLimitDb = MAX_LIMIT_DB): number | null {
  if (!Number.isFinite(lufs) || lufs < -70) return null;
  const toTarget = target.lufs - lufs;
  return Number.isFinite(truePeak) ? Math.min(toTarget, target.truePeak - truePeak + maxLimitDb) : toTarget;
}

/**
 * The ffmpeg filter for a peak-safe gain: the gain, then the limiter at (ceiling - margin) on a 4x oversampled signal
 * (latency compensated, no auto level), back to 48 kHz. `extraDb` is the post-encode trim. Pure.
 */
export function peakSafeFilter(gainDb: number, ceilingDb: number, extraDb = 0): string {
  const limit = Math.min(1, Math.max(0.0625, 10 ** ((ceilingDb - LIMITER_MARGIN_DB) / 20)));
  return `volume=${gainDb.toFixed(2)}dB,aresample=192000,alimiter=limit=${limit.toFixed(5)}:attack=1:release=60:level=disabled:latency=1,aresample=48000${extraDb ? `,volume=${extraDb.toFixed(2)}dB` : ""}`;
}

/**
 * Encode `wav` under the film's picture with the peak-safe gain, measure the result (ebur128 on the encoded file), and
 * trim once if the true peak still passes the ceiling. Returns the measured result and the trim used (dB, <= 0).
 */
export async function encodeUnderCeiling(filmFile: string, wav: string, out: string, gainDb: number | null, ceilingDb: number, opts: { endSec?: number; videoOptional?: boolean } = {}): Promise<{ lufs: number; truePeak: number; trimDb: number }> {
  const enc = (extra: number) => run("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", "-i", filmFile, "-i", wav, "-map", opts.videoOptional ? "0:v?" : "0:v", "-map", "1:a", "-c:v", "copy", "-af",
    `${gainDb === null ? "anull" : peakSafeFilter(gainDb, ceilingDb, extra)}${opts.endSec ? `,atrim=end=${opts.endSec.toFixed(6)}` : ""}`, "-c:a", "aac", "-b:a", "192k", "-ar", "48000", "-ac", "2", "-movflags", "+faststart", out], { maxBuffer: 16 * 1024 * 1024 });
  await enc(0);
  const first = await measureLoudness(out);
  if (gainDb === null || !(first.truePeak > ceilingDb)) return { ...first, trimDb: 0 };
  const trimDb = -(first.truePeak - ceilingDb + TRIM_MARGIN_DB);
  await enc(trimDb);
  return { ...(await measureLoudness(out)), trimDb };
}

/** Integrated loudness / true peak of a file's audio (ffmpeg ebur128). */
export async function measureLoudness(file: string): Promise<{ lufs: number; truePeak: number }> {
  const { stderr } = await run("ffmpeg", ["-hide_banner", "-nostats", "-i", file, "-map", "0:a", "-af", "ebur128=peak=true", "-f", "null", "-"], { maxBuffer: 64 * 1024 * 1024 });
  const summary = stderr.slice(stderr.lastIndexOf("Summary:"));
  const lufs = Number(/I:\s+(-?[\d.]+|-inf) LUFS/.exec(summary)?.[1] ?? NaN);
  const truePeak = Number(/Peak:\s+(-?[\d.]+|-inf) dBFS/.exec(summary)?.[1] ?? NaN);
  return { lufs, truePeak };
}

/**
 * The sound mix, on the cut film: the film's own audio (clip sound, silence beats already silent) + the music bed
 * (level, ducks, drop-outs) + the ambience cues, the film's fade in/out, then a two-pass loudnorm to -14 LUFS.
 * The picture is copied untouched. Returns the new film and the measured loudness.
 */
export async function mixSound(film: Buffer, mix: MixInput): Promise<{ film: Buffer; lufs: number; truePeak: number; limitDb?: number; trimDb?: number; musicLoops?: number }> {
  const dir = await mkdtemp(join(tmpdir(), "frameloop-sound-"));
  try {
    const filmFile = join(dir, "film.mp4");
    await writeFile(filmFile, film);
    const { stdout } = await run("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", filmFile]);
    const T = Number(stdout.trim());
    if (!(T > 0)) throw new Error("film has no duration");
    const inputs: string[] = ["-i", filmFile];
    const filters: string[] = [];
    const labels: string[] = [];
    let n = 1;
    const fmt = "aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo";
    // §4e-2: with a voice track the clips' own sound is muted (the voice is the film's only dialogue)
    filters.push(`[0:a]${fmt},apad,atrim=end=${T.toFixed(6)},asetpts=PTS-STARTPTS${mix.voice ? ",volume=0" : ""}[dia]`);
    labels.push("[dia]");
    // VO lane ducking: by level when the lines are timed, else by sidechain from the voice (music always; ambience too)
    const speech = mix.voice?.audio.length && mix.speech?.length ? mix.speech : null;
    const ambOn = mix.cues.some((c) => { const src = mix.sources.get(c.key); return !!src && src.kind !== "silence" && c.endSec - c.startSec > 0.01; });
    const scMusic = !!mix.voice?.audio.length && !speech && !!mix.music?.length;
    const scAmb = !!mix.voice?.audio.length && !speech && ambOn;
    if (mix.voice?.audio.length) {
      const v = join(dir, "voice.bin");
      await writeFile(v, mix.voice.audio);
      inputs.push("-i", v);
      const off = mix.voice.offsetSec ?? 0;
      filters.push(`[${n++}:a]${fmt},atrim=start=${off.toFixed(4)},asetpts=PTS-STARTPTS,apad,atrim=end=${T.toFixed(6)},volume=${(mix.voice.gainDb ?? 0).toFixed(2)}dB${scMusic || scAmb ? `,asplit=${1 + Number(scMusic) + Number(scAmb)}[voice]${scMusic ? "[vsc]" : ""}${scAmb ? "[vsc2]" : ""}` : "[voice]"}`);
      labels.push("[voice]");
    }
    // action motion: the beat of silence before a hero hit, on the music and the ambience (film time: after adelay)
    const dip = mix.dips?.length ? `,volume='${gainExpr(mix.dips.map((d) => ({ ...d, db: null, why: "hero dip" })), CONTACT_SOUND.dipRampSec)}':eval=frame` : "";
    let musicLoops = 0;
    if (mix.music?.length) {
      const m = join(dir, "music.bin");
      await writeFile(m, mix.music);
      // gap #16: a bed shorter than the film (the composer caps at 60 s; a film can run longer) loops with a crossfade
      // instead of leaving the rest of the film without music
      const mlen = Number((await run("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", m])).stdout.trim()) || 0;
      musicLoops = musicLoopsFor(mlen, T);
      const first = n;
      for (let i = 0; i <= musicLoops; i++) { inputs.push("-i", m); n++; }
      const src = musicLoops ? (() => {
        let prev = `[${first}:a]`;
        for (let i = 1; i <= musicLoops; i++) { filters.push(`${prev}[${first + i}:a]acrossfade=d=${MUSIC_LOOP_XFADE_SEC}:c1=tri:c2=tri[ml${i}]`); prev = `[ml${i}]`; }
        return prev;
      })() : `[${first}:a]`;
      const duck = speech ? `,volume='${gainExpr(speech.map((r) => ({ ...r, db: SPEECH_DUCK.musicDb })), SPEECH_DUCK.rampSec)}':eval=frame[mus]` : scMusic ? `[mus0];[mus0][vsc]sidechaincompress=threshold=${VOICE_DUCK.threshold}:ratio=${VOICE_DUCK.ratio}:attack=${VOICE_DUCK.attackMs}:release=${VOICE_DUCK.releaseMs}[mus]` : "[mus]";
      filters.push(`${src}${fmt},apad,atrim=end=${T.toFixed(6)},asetpts=PTS-STARTPTS,volume=${MUSIC_GAIN_DB}dB,volume='${gainExpr(mix.gains)}':eval=frame${dip}${duck}`);
      labels.push("[mus]");
    }
    const ambDuck = speech ? `,volume='${gainExpr(speech.map((r) => ({ ...r, db: SPEECH_DUCK.ambienceDb })), SPEECH_DUCK.rampSec)}':eval=frame` : "";
    const ambLabels: string[] = [];
    for (const [k, c] of mix.cues.entries()) {
      const src = mix.sources.get(c.key);
      const len = c.endSec - c.startSec;
      if (!src || src.kind === "silence" || len <= 0.01) continue;
      if (src.kind === "file") inputs.push("-stream_loop", "-1", "-i", src.path);
      else inputs.push("-f", "lavfi", "-t", (len + 0.1).toFixed(4), "-i", PINK_NOISE);
      const fades = [c.fadeInSec ? `afade=t=in:st=0:d=${c.fadeInSec.toFixed(4)}` : "", c.fadeOutSec ? `afade=t=out:st=${(len - c.fadeOutSec).toFixed(4)}:d=${c.fadeOutSec.toFixed(4)}` : ""].filter(Boolean);
      filters.push(`[${n++}:a]${fmt},atrim=end=${len.toFixed(4)},asetpts=PTS-STARTPTS,volume=${src.gainDb}dB${fades.length ? `,${fades.join(",")}` : ""},adelay=${Math.round(c.startSec * 1000)}:all=1${dip}${ambDuck}[amb${k}]`);
      ambLabels.push(`[amb${k}]`);
    }
    if (scAmb && ambLabels.length) {
      // the beds summed on one bus (as the final amix would), then ducked under the voice
      filters.push(`${ambLabels.join("")}amix=inputs=${ambLabels.length}:duration=longest:normalize=0,apad,atrim=end=${T.toFixed(6)}[ambsum];[ambsum][vsc2]sidechaincompress=threshold=${AMB_VOICE_DUCK.threshold}:ratio=${AMB_VOICE_DUCK.ratio}:attack=${AMB_VOICE_DUCK.attackMs}:release=${AMB_VOICE_DUCK.releaseMs}[ambbus]`);
      labels.push("[ambbus]");
    } else labels.push(...ambLabels);
    for (const [k, { cue, source }] of (mix.sfx ?? []).entries()) {
      if (cue.startSec >= T) continue;
      if (source.kind === "file") inputs.push("-i", source.path);
      else inputs.push("-f", "lavfi", "-i", source.lavfi);
      filters.push(`[${n++}:a]${fmt},atrim=end=${cue.durSec.toFixed(4)},asetpts=PTS-STARTPTS,volume=${source.gainDb}dB,adelay=${Math.round(cue.startSec * 1000)}:all=1[sfx${k}]`);
      labels.push(`[sfx${k}]`);
    }
    for (const [k, { cue, source }] of (mix.hits ?? []).entries()) {
      const p = hitPlacement(cue, source);
      if (p.startSec >= T || p.durSec <= 0.01) continue;
      if (source.kind === "file") inputs.push("-i", source.path);
      else inputs.push("-f", "lavfi", "-i", source.lavfi);
      const fade = p.fadeOutSec ? `,afade=t=out:st=${Math.max(0, p.durSec - p.fadeOutSec).toFixed(4)}:d=${p.fadeOutSec.toFixed(4)}` : "";
      // adelay in samples (48 kHz): the transient lands on the contact to the sample, not the millisecond
      filters.push(`[${n++}:a]${fmt},atrim=end=${p.durSec.toFixed(4)},asetpts=PTS-STARTPTS${fade},volume=${source.gainDb}dB,adelay=${Math.round(p.startSec * 48000)}S:all=1[hit${k}]`);
      labels.push(`[hit${k}]`);
    }
    const tail = [
      mix.silence ? `volume='${gainExpr([{ ...mix.silence, db: null, why: "pre-payoff silence" }], SILENCE_RAMP_SEC)}':eval=frame` : "",
      mix.fadeInSec ? `afade=t=in:st=0:d=${mix.fadeInSec}` : "", mix.fadeOutSec ? `afade=t=out:st=${Math.max(0, T - mix.fadeOutSec).toFixed(6)}:d=${mix.fadeOutSec}` : "",
    ].filter(Boolean);
    filters.push(`${labels.join("")}amix=inputs=${labels.length}:duration=first:normalize=0,atrim=end=${T.toFixed(6)}${tail.length ? `,${tail.join(",")}` : ""}[mix]`);
    const mixed = join(dir, "mix.wav");
    await run("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", ...inputs, "-filter_complex", filters.join(";"), "-map", "[mix]", "-c:a", "pcm_f32le", "-ar", "48000", mixed], { maxBuffer: 16 * 1024 * 1024 });
    // two passes: measure (ebur128, BS.1770), then ONE gain to -14 LUFS with the oversampled limiter holding the true
    // peak <= -1.5 dBTP (gap #16), checked on the encoded film (one trim if the encode overshoots).
    // Not loudnorm's second pass: its own meter read the 6 s test mix 1.3 dB quieter than ebur128 (-32.4 vs -31.0 LUFS)
    // and the film came out at -12.7 LUFS; a gain from the standard meter lands on the target (test: sound.test.ts).
    const pre = await measureLoudness(mixed);
    const gainDb = loudnessGainDb(pre.lufs, pre.truePeak); // null: a silent mix has no loudness to normalise
    const out = join(dir, "out.mp4");
    const loud = await encodeUnderCeiling(filmFile, mixed, out, gainDb, TARGET_TP, { endSec: T });
    const limitDb = gainDb === null ? 0 : Math.max(0, Math.round((gainDb - (TARGET_TP - pre.truePeak)) * 100) / 100);
    return { film: await readFile(out), lufs: loud.lufs, truePeak: loud.truePeak, ...(limitDb ? { limitDb } : {}), ...(loud.trimDb ? { trimDb: Math.round(loud.trimDb * 100) / 100 } : {}), ...(musicLoops ? { musicLoops } : {}) };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** What the assembly job records under request.sound. */
export interface SoundRecord {
  applied: boolean;
  reason?: string;
  music?: { provider: string; caption: string; bpm: number; beats: number; usd: number; seconds?: Record<string, number>; cold?: boolean } | { skipped: string };
  snapped?: SnapMove[];
  ambience?: { key: AmbienceKey; from: string; startSec: number; endSec: number }[];
  /** C6: every SFX accent (what, when, why, from which file or synth) and the pre-payoff silence */
  sfx?: { key: string; atSec: number; why: string; from: string }[];
  silence?: { startSec: number; endSec: number } | null;
  /** action motion: every contact layer (layer:kind, when it starts, the contact it is aimed at, from which file or synth) */
  hits?: { key: string; startSec: number; contactSec: number; gainDb: number; why: string; from: string }[];
  /** action motion: the music / ambience dips before the hero hits */
  dips?: { startSec: number; endSec: number; why: string }[];
  /** the hand-dropped SFX library (sfxLibrary.ts): how many entries were used, which were rejected and why */
  sfxLibrary?: { manifest: string; accents: number; hits: number; ambience?: number; rejected: { file: string; why: string }[] };
  /** VO lane ducking of the music + ambience under the voice: by the timed lines (level) or by sidechain */
  ducking?: { mode: "speech"; ranges: { startSec: number; endSec: number }[]; musicDb: number; ambienceDb: number } | { mode: "sidechain" };
  lufs?: number;
  truePeak?: number;
  /** gap #16: how deep the limiter works on the loudest transient (dB past the true-peak headroom), and the post-encode trim */
  limitDb?: number;
  trimDb?: number;
  /** gap #16: extra crossfaded copies of a music bed shorter than the film */
  musicLoops?: number;
}

/**
 * The music half, run between the EDL and the cut (editFilm's beforeCut): compose a bed as long as the film (+1 s
 * for the snaps), then snap the cuts to its beats. A composer failure keeps the EDL and records why (the film still
 * gets ambience + loudness); a network drop is rethrown so the job pauses (CLAUDE.md: never ship unfinished for it).
 */
export async function composeAndSnap(edl: Edl, limits: Map<string, SnapLimit>, args: { composer: MusicComposer | null; plan: SoundPlan | null; logger?: Logger }): Promise<{ edl: Edl; music?: MusicResult; record: NonNullable<SoundRecord["music"]>; snapped: SnapMove[] }> {
  if (!args.composer) return { edl, record: { skipped: "AUDIO_ENABLED but MODAL_AUDIO_URL / MODAL_PROXY_KEY / MODAL_PROXY_SECRET are not set" }, snapped: [] };
  const { caption, bpm } = musicPrompt(args.plan);
  const filmSec = edl.filmSec ?? entryFrames(edl).total / FILM_FPS;
  try {
    const music = await args.composer.compose({ caption, bpm, durationSec: Math.ceil((filmSec + 1) * 10) / 10 });
    const { edl: snapped, moves } = snapToBeats(edl, music.beats, limits);
    args.logger?.info({ bpm: music.bpm, beats: music.beats.length, snapped: moves.length, usd: music.usd }, "music bed made; cuts snapped to the beat");
    return { edl: snapped, music, snapped: moves, record: { provider: args.composer.id, caption, bpm: music.bpm, beats: music.beats.length, usd: music.usd, seconds: music.seconds, cold: music.cold } };
  } catch (err) {
    if (err instanceof NetworkDownError) throw err;
    const reason = (err as Error).message.slice(0, 300);
    args.logger?.warn({ reason }, "no music bed; ambience only");
    return { edl, record: { skipped: `music failed: ${reason}` }, snapped: [] };
  }
}

/** The ambience + mix half, on the cut film. Every place's bed is resolved (CC0 file or fallback) and recorded. */
export async function soundMix(film: Buffer, edl: Edl, args: { music?: MusicResult; plan: SoundPlan | null; keyOf: (shotId: string) => AmbienceKey | null; env: NodeJS.ProcessEnv; voice?: MixInput["voice"]; seed?: string; speechLines?: readonly { startSec: number; endSec: number }[] }): Promise<{ film: Buffer; lufs: number; truePeak: number; limitDb?: number; trimDb?: number; musicLoops?: number; ambience: NonNullable<SoundRecord["ambience"]>; sfx: NonNullable<SoundRecord["sfx"]>; silence: SoundRecord["silence"]; hits?: SoundRecord["hits"]; dips?: SoundRecord["dips"]; ducking?: SoundRecord["ducking"]; sfxLibrary?: SoundRecord["sfxLibrary"] }> {
  const cues = ambienceCues(edl, args.keyOf);
  // the hand-dropped SFX library (manifest; empty or missing = the synths and the room-tone fallback, as before)
  const lib = loadSfxLibrary(args.env);
  const sources = new Map<AmbienceKey, AmbienceSource>();
  for (const c of cues) if (!sources.has(c.key)) sources.set(c.key, resolveAmbience(c.key, args.env, existsSync, undefined, lib.ambience));
  const first = edl.entries[0];
  // C6 sound design: SFX accents on the big moves, music hits (a lift) on the big-move peaks, silence before the payoff
  const accents = withAccents(lib);
  const bank = lib.hits.length ? [...HIT_BANK, ...lib.hits] : HIT_BANK;
  const sfx = sfxCues(edl, args.plan?.shots ?? []).map((cue) => ({ cue, source: resolveSfx(cue.key, cue.durSec, args.env, existsSync, accents) }));
  const silence = prePayoffSilence(edl);
  const gains = [...musicGainRanges(edl), ...(args.music ? musicHitRanges(edl) : [])];
  // action motion: a layered hit on every contact (edl.contacts), the beat of silence before the hero hit
  const hitCues = contactCues(edl);
  const seed = args.seed ?? filmSoundSeed(edl);
  const hits = hitCues.map((cue) => ({ cue, source: resolveHit(cue, seed, args.env, existsSync, bank) }));
  const dips = heroDips(edl, hitCues);
  // VO lane ducking: with a voice track and its timed lines, level automation under the lines (else sidechain)
  // lip-sync stream: per-shot recordings give their own timed lines (film time) when the plan has no dialogue
  const lines = args.speechLines?.length ? args.speechLines : args.plan?.dialogue;
  const speech = args.voice && lines?.length ? speechDuckRanges(lines) : [];
  const r = await mixSound(film, { ...(args.music ? { music: args.music.bytes } : {}), ...(args.voice ? { voice: args.voice } : {}), ...(speech.length ? { speech } : {}), cues, gains, sources, sfx, silence, ...(hits.length ? { hits } : {}), ...(dips.length ? { dips } : {}), fadeInSec: first?.cutIn === "fade_in" ? first.cutInSec ?? 0 : 0, fadeOutSec: edl.fadeOutSec });
  const from = (s: AmbienceSource | undefined) => (!s ? "none" : s.kind === "file" ? s.path : `${s.kind} (${s.reason})`);
  return {
    ...r, ambience: cues.map((c) => ({ key: c.key, from: from(sources.get(c.key)), startSec: c.startSec, endSec: c.endSec })),
    sfx: sfx.map(({ cue, source }) => ({ key: cue.key, atSec: cue.peakSec, why: cue.why, from: source.kind === "file" ? source.path : `synth (${source.reason})` })), silence,
    ...(hits.length ? { hits: hits.map(({ cue, source }) => ({ key: `${cue.layer}:${cue.kind}`, startSec: hitPlacement(cue, source).startSec, contactSec: cue.contactSec, gainDb: source.gainDb, why: cue.why, from: source.kind === "file" ? source.path : `synth (${source.reason})` })) } : {}),
    ...(dips.length ? { dips } : {}),
    ...(lib.accents.length || lib.hits.length || lib.ambience.length || lib.rejected.length ? { sfxLibrary: { manifest: lib.manifest, accents: lib.accents.length, hits: lib.hits.length, ambience: lib.ambience.length, rejected: lib.rejected } } : {}),
    ...(args.voice ? { ducking: speech.length ? { mode: "speech" as const, ranges: speech.map((x) => ({ startSec: x.startSec, endSec: x.endSec })), musicDb: SPEECH_DUCK.musicDb, ambienceDb: SPEECH_DUCK.ambienceDb } : { mode: "sidechain" as const } } : {}),
  };
}
