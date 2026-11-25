import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { entrySpans } from "./sound";
import type { Edl } from "./edl";

/**
 * C6 sound design pass: SFX accents on the big moves, music hits on the EDL's big-move peaks, and a short silence
 * before the payoff. Like the ambience beds (ambience.ts), nothing is downloaded by code: Shayan puts each CC0 file in
 * SFX_DIR (default <repo>/assets/sfx, git-ignored) under the name below and fills its `source` (the file's own page,
 * where CC0 1.0 was read, and the date). A sound whose source is not recorded is NEVER used, even when the file is
 * there: the film gets a simple ffmpeg-synthesised one instead (lavfi), so the pass works offline with no files.
 */
export const SFX_KEYS = ["whoosh", "impact", "hit"] as const;
export type SfxKey = (typeof SFX_KEYS)[number];

export interface SfxEntry {
  key: SfxKey;
  /** file name inside SFX_DIR (WAV/FLAC, 48 kHz, the sound starting at 0 s) */
  file: string;
  /** what it is for */
  use: string;
  /** mix level under the film, dB (tune after listening: NOT MEASURED) */
  gainDb: number;
  /** CC0 provenance, filled by hand: null = not cleared, the file is not used */
  source: { url: string; licence: "CC0-1.0"; checkedOn: string } | null;
}

export const SFX: readonly SfxEntry[] = [
  { key: "whoosh", file: "whoosh.flac", use: "whip pans, crash zooms, push-throughs (the air of a fast camera move)", gainDb: -16, source: null },
  { key: "impact", file: "impact.flac", use: "landings and stops (a crash zoom lands, a body lands, something stops dead)", gainDb: -14, source: null },
  { key: "hit", file: "hit.flac", use: "music hit on a big camera move's peak (a low cinematic boom)", gainDb: -15, source: null },
];

export const sfxDir = (env: NodeJS.ProcessEnv) => resolve(env.SFX_DIR ?? join(process.cwd(), "assets", "sfx"));

/** Where a sound comes from: the CC0 file (present AND source recorded) or an ffmpeg lavfi synth of `durSec`. */
export type SfxSource = { key: SfxKey; kind: "file"; path: string; gainDb: number } | { key: SfxKey; kind: "synth"; lavfi: string; gainDb: number; reason: string };

const STEREO = "aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo";
const f3 = (v: number) => v.toFixed(3);

/**
 * The offline synths (no commas inside expressions: lavfi graphs split on them). whoosh = band-passed pink noise that
 * swells over 70% of its length and falls away; impact = a pitch-dropping low thump; hit = a longer sub boom with a
 * short noise crack. Pure.
 */
export function synthSfx(key: SfxKey, durSec: number): string {
  const d = Math.max(0.15, durSec);
  if (key === "whoosh") return `anoisesrc=color=pink:sample_rate=48000:amplitude=0.9:seed=11:duration=${f3(d)},highpass=f=250,lowpass=f=4000,afade=t=in:st=0:d=${f3(d * 0.7)}:curve=qsin,afade=t=out:st=${f3(d * 0.7)}:d=${f3(d * 0.3)}:curve=exp,${STEREO}`;
  if (key === "impact") return `aevalsrc=0.9*sin(2*PI*(42+110*exp(-20*t))*t)*exp(-7*t):s=48000:d=${f3(d)},${STEREO}`;
  return `aevalsrc=0.8*sin(2*PI*(34+60*exp(-9*t))*t)*exp(-2.8*t)+0.2*(2*random(0)-1)*exp(-30*t):s=48000:d=${f3(d)},${STEREO}`;
}

export function resolveSfx(key: SfxKey, durSec: number, env: NodeJS.ProcessEnv, exists: (p: string) => boolean = existsSync, manifest: readonly SfxEntry[] = SFX): SfxSource {
  const e = manifest.find((x) => x.key === key)!;
  const path = join(sfxDir(env), e.file);
  if (!exists(path)) return { key, kind: "synth", lavfi: synthSfx(key, durSec), gainDb: e.gainDb, reason: `${e.file} not in ${sfxDir(env)}` };
  if (!e.source) return { key, kind: "synth", lavfi: synthSfx(key, durSec), gainDb: e.gainDb, reason: `${e.file} has no CC0 source recorded in sfx.ts: not used` };
  return { key, kind: "file", path, gainDb: e.gainDb };
}

/** One sound on the film timeline: it plays from startSec for durSec; peakSec is the moment it is aimed at. */
export interface SfxCue { key: SfxKey; startSec: number; durSec: number; peakSec: number; why: string }

/** Whoosh length (a whip pan's own length, a crash zoom's run), clamped. */
export const WHOOSH_SEC: [number, number] = [0.3, 0.6];
export const IMPACT_SEC = 0.6;
export const HIT_SEC = 1.2;
/** The music lifts by this much around a big-move peak (a "hit" in the bed) ... */
export const HIT_LIFT_DB = 3;
export const HIT_LIFT_SEC: [number, number] = [0.15, 0.35]; // before, after the peak
/** ... and the whole mix goes quiet for this long right before the payoff beat (the hero entry). */
export const PRE_PAYOFF_SILENCE_SEC = 0.4;

/** Action words that land or stop: an impact on the cut out of that shot (the editor cuts on the action). */
export const LANDING_WORDS = /\b(lands?|landing|landed|touches down|slams?( shut| down)?|thuds?|stops? dead|skids? to a stop|hits the (ground|floor|water|wall)|crashes (into|down|onto)|drops? onto|jumps? down)\b/i;

export interface SfxPlanShot { id: string; action?: string; spec?: { transitionOut?: string; action?: string } }

const clamp = (v: number, [a, b]: [number, number]) => Math.min(b, Math.max(a, v));
const r4 = (v: number) => Math.round(v * 1e4) / 1e4;

/** The whole-mix silence window before the payoff (null: the payoff is the first entry or not in the cut). Pure. */
export function prePayoffSilence(edl: Edl, sec = PRE_PAYOFF_SILENCE_SEC): { startSec: number; endSec: number } | null {
  const i = edl.entries.findIndex((e) => !e.kind && e.shotId === edl.look.heroShotId);
  if (i <= 0) return null;
  const at = entrySpans(edl)[i - 1]!.cutAfter!;
  return at - sec > 0.2 ? { startSec: r4(at - sec), endSec: r4(at) } : null;
}

/**
 * The SFX cues of a cut: a whoosh into every whip pan (peaking on the cut), into every crash zoom (peaking where it
 * lands) and on every push-through cut; an impact where a crash zoom lands and on the cut out of a shot whose action
 * lands or stops; a music "hit" on every big-move peak (edl.peaks). Cues aimed inside the pre-payoff silence are dropped
 * (the silence wins). Sorted by time. Pure.
 */
export function sfxCues(edl: Edl, shots: readonly SfxPlanShot[] = []): SfxCue[] {
  const spans = entrySpans(edl);
  const out: SfxCue[] = [];
  const whoosh = (peak: number, len: number, why: string) => {
    const d = clamp(len, WHOOSH_SEC);
    out.push({ key: "whoosh", startSec: r4(Math.max(0, peak - d * 0.7)), durSec: r4(d), peakSec: r4(peak), why });
  };
  const hitAt = (key: "impact" | "hit", peak: number, why: string) => out.push({ key, startSec: r4(peak), durSec: key === "impact" ? IMPACT_SEC : HIT_SEC, peakSec: r4(peak), why });
  edl.entries.forEach((e, i) => {
    const s = spans[i]!;
    if (e.kind) return;
    if (e.cutIn === "whip_pan" && i > 0) whoosh(spans[i - 1]!.cutAfter!, e.cutInSec ?? WHOOSH_SEC[0], `whip pan into ${e.shotId}`);
    if (e.camera && (e.camera.kind === "crash_zoom_in" || e.camera.kind === "crash_zoom_out")) {
      const land = s.start + (e.camera.peakSec ?? e.camera.endSec);
      whoosh(land, e.camera.endSec - e.camera.startSec, `${e.camera.kind.replace(/_/g, " ")} on ${e.shotId}`);
      hitAt("impact", land, `${e.camera.kind.replace(/_/g, " ")} lands (${e.shotId})`);
    }
    const plan = shots.find((p) => p.id === e.shotId);
    const cut = s.cutAfter;
    if (plan?.spec?.transitionOut === "push_through" && cut !== undefined) whoosh(cut, 0.5, `push-through out of ${e.shotId}`);
    // WORKFLOWS_PLAN §4e: the world switch = a whoosh on the cut (the crowd swell comes from world B's ambience)
    const sw = plan?.spec?.transitionOut;
    if ((sw === "snap_flash" || sw === "blink" || sw === "phone_portal" || sw === "world_swap") && cut !== undefined) whoosh(cut, 0.6, `world switch (${sw.replace("_", " ")}) out of ${e.shotId}`);
    if (plan && LANDING_WORDS.test(`${plan.spec?.action ?? ""} ${plan.action ?? ""}`)) hitAt("impact", cut ?? Math.max(0, s.end - 0.1), `the action lands / stops (${e.shotId})`);
  });
  for (const p of edl.peaks ?? []) hitAt("hit", p.filmSec, `music hit on the ${p.move.replace(/_/g, " ")} peak (${p.shotId})`);
  const quiet = prePayoffSilence(edl);
  const kept = quiet ? out.filter((c) => !(c.peakSec >= quiet.startSec - 0.05 && c.peakSec <= quiet.endSec + 0.05)) : out;
  // one sound of a kind per moment (a crash zoom on a big-move peak would otherwise stack two booms)
  const seen = new Set<string>();
  return kept.sort((a, b) => a.startSec - b.startSec).filter((c) => {
    const k = `${c.key === "whoosh" ? "w" : "i"}@${Math.round(c.peakSec * 10)}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

/** The music lifts around each big-move peak (positive dB ranges for gainExpr). Pure. */
export function musicHitRanges(edl: Edl): { startSec: number; endSec: number; db: number; why: string }[] {
  return (edl.peaks ?? []).map((p) => ({ startSec: r4(p.filmSec - HIT_LIFT_SEC[0]), endSec: r4(p.filmSec + HIT_LIFT_SEC[1]), db: HIT_LIFT_DB, why: `music hit (${p.shotId} ${p.move})` }));
}
