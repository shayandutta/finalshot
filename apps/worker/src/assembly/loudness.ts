import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { encodeUnderCeiling, MAX_LIMIT_DB, measureLoudness } from "./sound";

const run = promisify(execFile);

/**
 * Loudness targets per platform (ads gap #5 / #13): the final mix normalisation pass, on the finished film's audio.
 * social = -14 LUFS / -1 dBTP (the streaming / social norm), broadcast = EBU R128 -23 LUFS / -1 dBTP, default = -16 LUFS
 * / -1 dBTP. OFF unless set: LOUDNESS_TARGET=social|broadcast|default (or a plan's `loudness`, read defensively); unset
 * = today's films unchanged (the sound mix keeps its own -14 LUFS gain when AUDIO_ENABLED).
 */
export const LOUDNESS_TARGETS = {
  social: { lufs: -14, truePeak: -1 },
  broadcast: { lufs: -23, truePeak: -1 },
  default: { lufs: -16, truePeak: -1 },
} as const;
export type LoudnessPlatform = keyof typeof LOUDNESS_TARGETS;
/** The film is re-gained when the measured result is off the target by more than this (LU). */
export const LOUDNESS_TOLERANCE_LU = 0.5;

/** The platform target, or null (off): env LOUDNESS_TARGET wins, then the film's param, then the plan's `loudness`. Pure. */
export function loudnessTargetOf(env: NodeJS.ProcessEnv, filmParam?: unknown, plan?: { loudness?: unknown } | null): LoudnessPlatform | null {
  const v = env.LOUDNESS_TARGET ?? filmParam ?? plan?.loudness;
  return v === "social" || v === "broadcast" || v === "default" ? v : null;
}

/** loudnorm's first-pass numbers (print_format=json, the last JSON block on stderr). Pure. */
export interface LoudnormMeasure { input_i: string; input_tp: string; input_lra: string; input_thresh: string; target_offset: string; normalization_type?: string }
export function parseLoudnormJson(stderr: string): LoudnormMeasure {
  const end = stderr.lastIndexOf("}");
  const start = stderr.lastIndexOf("{", end);
  if (start < 0 || end < 0) throw new Error("loudnorm printed no measurement");
  return JSON.parse(stderr.slice(start, end + 1)) as LoudnormMeasure;
}

/** The LRA asked of loudnorm: at least the source's (+1), so the second pass can stay linear (no compression). Pure. */
export const loudnormLra = (inputLra: number) => Math.min(50, Math.max(7, Math.ceil(Number.isFinite(inputLra) ? inputLra : 0) + 1));

/**
 * The one corrective gain (dB) that takes `lufs` to the target, at most `maxLimitDb` past the true-peak headroom (the
 * oversampled limiter of the encode holds the rest: gap #16). maxLimitDb 0 = never past the ceiling. Pure.
 */
export function correctionDb(lufs: number, truePeak: number, target: { lufs: number; truePeak: number }, maxLimitDb = 0): number {
  const toTarget = target.lufs - lufs;
  return Number.isFinite(truePeak) ? Math.min(toTarget, target.truePeak - truePeak + maxLimitDb) : toTarget;
}

export interface LoudnessRecord {
  platform: LoudnessPlatform;
  target: { lufs: number; truePeak: number };
  applied: boolean;
  reason?: string;
  before?: { lufs: number; truePeak: number };
  after?: { lufs: number; truePeak: number };
  /** "loudnorm 2-pass linear" | "loudnorm 2-pass dynamic", plus "+ gain x dB" when the meter check corrected it */
  method?: string;
}

/**
 * The pass: audio out to 48 kHz float WAV, loudnorm pass 1 (measure), pass 2 with the measured values (linear when the
 * source allows it), then ebur128 (the standard meter, as the sound mix uses) checks the result: off by more than
 * LOUDNESS_TOLERANCE_LU -> one linear gain (capped by the true-peak ceiling). The picture is copied untouched; the audio
 * is encoded once (AAC 192k). A film with no audio, or a silent one, is returned as it was (recorded why).
 */
export async function normaliseLoudness(film: Buffer, platform: LoudnessPlatform): Promise<{ film: Buffer; record: LoudnessRecord }> {
  const target = LOUDNESS_TARGETS[platform];
  const rec: LoudnessRecord = { platform, target: { ...target }, applied: false };
  const dir = await mkdtemp(join(tmpdir(), "frameloop-loud-"));
  try {
    const src = join(dir, "film.mp4"), wav = join(dir, "a.wav"), norm = join(dir, "n.wav"), out = join(dir, "out.mp4");
    await writeFile(src, film);
    const { stdout } = await run("ffprobe", ["-v", "error", "-show_entries", "stream=codec_type", "-of", "csv=p=0", src]);
    if (!stdout.split("\n").some((l) => l.trim() === "audio")) return { film, record: { ...rec, reason: "the film has no audio" } };
    await run("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", "-i", src, "-map", "0:a:0", "-ac", "2", "-ar", "48000", "-c:a", "pcm_f32le", wav], { maxBuffer: 16 * 1024 * 1024 });
    const before = await measureLoudness(wav);
    rec.before = before;
    if (!Number.isFinite(before.lufs) || before.lufs <= -70) return { film, record: { ...rec, reason: "silent audio: nothing to normalise" } };
    const base = `I=${target.lufs}:TP=${target.truePeak}`;
    const p1 = await run("ffmpeg", ["-hide_banner", "-nostats", "-i", wav, "-af", `loudnorm=${base}:LRA=7:print_format=json`, "-f", "null", "-"], { maxBuffer: 64 * 1024 * 1024 });
    const m = parseLoudnormJson(p1.stderr);
    if (!Number.isFinite(Number(m.input_i)) || Number(m.input_i) <= -70) return { film, record: { ...rec, reason: "silent audio: nothing to normalise" } };
    const lra = loudnormLra(Number(m.input_lra));
    const p2 = await run("ffmpeg", ["-hide_banner", "-nostats", "-y", "-i", wav, "-af",
      `loudnorm=${base}:LRA=${lra}:measured_I=${m.input_i}:measured_TP=${m.input_tp}:measured_LRA=${m.input_lra}:measured_thresh=${m.input_thresh}:offset=${m.target_offset}:linear=true:print_format=json,aresample=48000`,
      "-c:a", "pcm_f32le", "-ar", "48000", norm], { maxBuffer: 64 * 1024 * 1024 });
    const type = (() => { try { return parseLoudnormJson(p2.stderr).normalization_type; } catch { return undefined; } })();
    let method = `loudnorm 2-pass ${type === "linear" ? "linear" : "dynamic"}`;
    const mid = await measureLoudness(norm);
    // gap #16 (measured on a rendered test film: loudnorm's dynamic pass + the AAC encode left -16.8 LUFS / -0.6 dBTP on
    // the "default" target): the correction may go up to MAX_LIMIT_DB past the true-peak headroom, the oversampled
    // limiter holds the peaks, and the encoded film is measured and trimmed once if its true peak still passes the ceiling
    let db = 0;
    if (Math.abs(mid.lufs - target.lufs) > LOUDNESS_TOLERANCE_LU) {
      db = correctionDb(mid.lufs, mid.truePeak, target, MAX_LIMIT_DB);
      method += ` + gain ${db.toFixed(2)} dB`;
    }
    const enc = await encodeUnderCeiling(src, norm, out, db, target.truePeak, { videoOptional: true });
    method += " + true-peak limiter";
    if (enc.trimDb) method += ` + trim ${enc.trimDb.toFixed(2)} dB`;
    return { film: await readFile(out), record: { ...rec, applied: true, after: { lufs: enc.lufs, truePeak: enc.truePeak }, method } };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
