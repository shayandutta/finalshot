import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { repoRoot } from "./ambience";
import { entrySpans } from "./sound";
import { ACTION_TUNING, type HitKind } from "@frameloop/shared";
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
  source: { url?: string; pack?: string; licence: "CC0-1.0" | "sonniss-gdc"; checkedOn: string } | null; // sonniss-gdc: via the manifest (sfxLibrary.ts)
}

export const SFX: readonly SfxEntry[] = [
  { key: "whoosh", file: "whoosh.flac", use: "whip pans, crash zooms, push-throughs (the air of a fast camera move)", gainDb: -16, source: null },
  { key: "impact", file: "impact.flac", use: "landings and stops (a crash zoom lands, a body lands, something stops dead)", gainDb: -14, source: null },
  { key: "hit", file: "hit.flac", use: "music hit on a big camera move's peak (a low cinematic boom)", gainDb: -15, source: null },
];

export const sfxDir = (env: NodeJS.ProcessEnv) => resolve(env.SFX_DIR ?? join(repoRoot(), "assets", "sfx"));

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
  // action motion: a contact's own layered hit wins over a camera-peak / landing cue at the same moment
  const kept = dropCuesNearContacts(quiet ? out.filter((c) => !(c.peakSec >= quiet.startSec - 0.05 && c.peakSec <= quiet.endSec + 0.05)) : out, edl.contacts);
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

/* ------------------------------------------------------------------------------------------------------------------ *
 * Action motion item 6 (docs/ACTION_MOTION_PLAN.md): layered hit sound keyed to each contact moment (edl.contacts).
 * The research (docs/research/ACTION_MOTION_RESEARCH.md, sound): a punch = attack + low body + tail from 2-4 stacked
 * impacts led by a whoosh; a beat of silence just before the biggest hit; separate banks per hit type.
 * ------------------------------------------------------------------------------------------------------------------ */

/** The layers of one hit: the whoosh pre-roll (ends on contact), then the impact stack (all start on contact). */
export const HIT_LAYERS = ["whoosh", "transient", "body", "tail", "sub"] as const;
export type HitLayer = (typeof HIT_LAYERS)[number];

/**
 * One file in a hit bank. Several entries per (kind, layer) = a bank: one is picked per hit from the film's seed (same
 * film = same sounds). `kind: "any"` entries serve every hit kind that has no bank of its own for that layer.
 * Licence: "sonniss-gdc" = a Sonniss GDC Game Audio Bundle (royalty-free, no attribution, NO AI/ML TRAINING), or
 * CC0-1.0. A file whose source is not recorded is never used (the layer is synthesised instead).
 */
export interface HitBankEntry {
  kind: HitKind | "any";
  layer: HitLayer;
  /** path inside SFX_DIR, e.g. "hits/punch/transient_01.wav" (WAV/FLAC, 48 kHz) */
  file: string;
  /**
   * where the hit sits inside the file (s): the file starts this much before the contact. Impact layers: the transient
   * (default 0, the sound starting at 0 s). Whoosh: where the whoosh peaks / ends (default: the first `lead` seconds play).
   */
  onsetSec?: number;
  /** extra level for this file, dB, on top of the layer's level (NOT MEASURED) */
  gainDb?: number;
  /** provenance, filled by hand: the pack's name, its licence (read on the pack's page), the date. null = not used. */
  source: { pack: string; licence: "sonniss-gdc" | "CC0-1.0"; checkedOn: string; url?: string } | null;
}

/** The hit banks. EMPTY until Shayan drops files in by hand (docs/SOUND.md "Hit banks"); every layer is synthesised meanwhile. */
export const HIT_BANK: readonly HitBankEntry[] = [];

/** Contact sound tuning. Every number is a first guess (TUNING, NOT MEASURED): calibrate by ear on a real film. */
export const CONTACT_SOUND = {
  /** camera-peak / landing cues aimed within this window of a contact are dropped: the contact wins */
  mergeWindowSec: 0.15,
  /** below this strength a hit is transient + body only; at or above it the tail joins (the hero always has it, plus the sub) */
  tailFromStrength: 0.35,
  /** a plan-only contact can carry strength 0; it still lands audibly at this floor */
  minStrength: 0.3,
  /** level drop at strength 0 against strength 1, dB (linear in strength) */
  strengthRangeDb: 8,
  /** the hero hit sits this much louder */
  heroBoostDb: 2,
  /** each layer's base level under the film, dB */
  layerGainDb: { whoosh: -18, transient: -11, body: -12, tail: -18, sub: -13 } as Readonly<Record<HitLayer, number>>,
  /** layer lengths, s (the whoosh = its lead; the tail by hit kind, HIT_SYNTH) */
  layerSec: { transient: 0.12, body: 0.5, sub: 1.3 },
  /** the music / ambience dip before the hero hit ramps in and out this fast (the bed is back on the hit) */
  dipRampSec: 0.03,
  /** hit kind when the plan named none */
  defaultKind: "body" as HitKind,
} as const;

/** Each hit kind's synth shape: the body's pitch (Hz), the transient's brightness (highpass Hz), the tail's length (s) and noise colour. */
export const HIT_SYNTH: Record<HitKind, { bodyHz: number; brightHz: number; tailSec: number; tailColor: "pink" | "brown" | "white" }> = {
  punch: { bodyHz: 85, brightHz: 1800, tailSec: 0.45, tailColor: "pink" },
  kick: { bodyHz: 70, brightHz: 1400, tailSec: 0.5, tailColor: "pink" },
  body: { bodyHz: 60, brightHz: 1000, tailSec: 0.6, tailColor: "brown" },
  weapon: { bodyHz: 110, brightHz: 3500, tailSec: 0.7, tailColor: "white" },
  prop: { bodyHz: 140, brightHz: 2500, tailSec: 0.6, tailColor: "white" },
  landing: { bodyHz: 55, brightHz: 900, tailSec: 0.7, tailColor: "brown" },
  crash: { bodyHz: 65, brightHz: 2000, tailSec: 1.4, tailColor: "white" },
  explosion: { bodyHz: 40, brightHz: 600, tailSec: 2.2, tailColor: "brown" },
};

/** FNV-1a 32-bit: the deterministic bank pick (same seed string = same file). Pure. */
export function seedHash(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return h >>> 0;
}

/** The film's sound seed: its shot order (same film = same sounds). Pure. */
export const filmSoundSeed = (edl: Edl) => edl.entries.map((e) => e.shotId).join("|");

/**
 * The offline synth for one layer of one hit kind (no commas inside expressions: lavfi graphs split on them). Every
 * impact layer is loudest at its 0 s (the contact); the whoosh swells up to its end (the contact). `v` (0-2) varies the
 * pitch / noise seed a little so repeated hits are not identical. Pure.
 */
export function synthHit(layer: HitLayer, kind: HitKind, durSec: number, v = 0): string {
  const s = HIT_SYNTH[kind];
  const dur = Math.max(0.05, durSec);
  const d = f3(dur);
  const k = 1 + 0.06 * (v - 1); // pitch variation +-6 %
  if (layer === "whoosh") return `anoisesrc=color=pink:sample_rate=48000:amplitude=0.9:seed=${21 + v}:duration=${d},highpass=f=300,lowpass=f=5000,afade=t=in:st=0:d=${f3(dur * 0.85)}:curve=qsin,afade=t=out:st=${f3(dur * 0.85)}:d=${f3(dur * 0.15)},${STEREO}`;
  if (layer === "transient") return `aevalsrc=0.9*(2*random(0)-1)*exp(-70*t)+0.6*sin(2*PI*${(s.bodyHz * 4 * k).toFixed(1)}*t)*exp(-45*t):s=48000:d=${d},highpass=f=${s.brightHz},${STEREO}`;
  if (layer === "body") return `aevalsrc=0.95*sin(2*PI*(${(s.bodyHz * k).toFixed(1)}+${(s.bodyHz * 1.6).toFixed(1)}*exp(-28*t))*t)*exp(-9*t):s=48000:d=${d},${STEREO}`;
  if (layer === "tail") return `anoisesrc=color=${s.tailColor}:sample_rate=48000:amplitude=0.8:seed=${31 + v}:duration=${d},lowpass=f=${Math.round(s.brightHz * 1.5)},afade=t=out:st=0:d=${d}:curve=exp,${STEREO}`;
  return `aevalsrc=0.9*sin(2*PI*(${(36 * k).toFixed(1)}+22*exp(-6*t))*t)*exp(-2.5*t):s=48000:d=${d},lowpass=f=120,${STEREO}`;
}

/** One layer of one contact on the film timeline: it plays from startSec for durSec; contactSec is the hit. */
export interface HitCue { layer: HitLayer; kind: HitKind; shotId: string; contactSec: number; startSec: number; durSec: number; gainDb: number; hero: boolean; why: string }

/**
 * The layers of every contact (edl.contacts), sorted by time: a whoosh pre-roll ending on the contact (lead from
 * ACTION_TUNING.whooshLeadSec, longer for harder hits), then transient + body starting on it, + the tail from
 * CONTACT_SOUND.tailFromStrength (always on the hero), + the sub on the hero only. Level scales with strength. A
 * contact inside the pre-payoff silence gets no sound (the silence wins, as for every other accent). Pure.
 */
export function contactCues(edl: Edl): HitCue[] {
  const out: HitCue[] = [];
  const T = edl.filmSec ?? entrySpans(edl).at(-1)?.end ?? Infinity;
  const quiet = edl.contacts?.length ? prePayoffSilence(edl) : null;
  for (const c of [...(edl.contacts ?? [])].sort((a, b) => a.filmSec - b.filmSec)) {
    if (!(c.filmSec >= 0 && c.filmSec < T)) continue;
    if (quiet && c.filmSec >= quiet.startSec && c.filmSec <= quiet.endSec) continue;
    const kind = c.hit ?? CONTACT_SOUND.defaultKind;
    const hero = c.hero === true;
    const s = Math.min(1, Math.max(CONTACT_SOUND.minStrength, c.strength));
    const level = -CONTACT_SOUND.strengthRangeDb * (1 - s) + (hero ? CONTACT_SOUND.heroBoostDb : 0);
    const [l0, l1] = ACTION_TUNING.whooshLeadSec;
    const lead = Math.min(c.filmSec, l0 + (l1 - l0) * s); // harder hits wind up longer
    const layers: HitLayer[] = ["whoosh", "transient", "body"];
    if (hero || s >= CONTACT_SOUND.tailFromStrength) layers.push("tail");
    if (hero) layers.push("sub");
    const why = `${hero ? "hero " : ""}${kind} contact on ${c.shotId} @ ${c.filmSec.toFixed(3)} s (strength ${c.strength.toFixed(2)})`;
    for (const layer of layers) {
      if (layer === "whoosh" && lead < 0.05) continue; // a hit in the film's first frames has no room for a pre-roll
      const durSec = layer === "whoosh" ? lead : layer === "tail" ? HIT_SYNTH[kind].tailSec : CONTACT_SOUND.layerSec[layer];
      out.push({ layer, kind, shotId: c.shotId, contactSec: r4(c.filmSec), startSec: r4(layer === "whoosh" ? c.filmSec - lead : c.filmSec), durSec: r4(durSec), gainDb: Math.round((CONTACT_SOUND.layerGainDb[layer] + level) * 100) / 100, hero, why });
    }
  }
  return out.sort((a, b) => a.startSec - b.startSec);
}

/** Drop the cues that would double a contact (aimed within mergeWindowSec of one): the contact wins. Pure. */
export function dropCuesNearContacts<T extends { peakSec: number }>(cues: readonly T[], contacts: readonly { filmSec: number }[] | undefined, win = CONTACT_SOUND.mergeWindowSec): T[] {
  if (!contacts?.length) return [...cues];
  return cues.filter((c) => !contacts.some((x) => Math.abs(x.filmSec - c.peakSec) <= win + 1e-9));
}

/** The music / ambience dips: silent for ACTION_TUNING.silenceBeforeHeroSec right before each hero hit, back on it. Pure. */
export function heroDips(edl: Edl, cues: readonly HitCue[] = contactCues(edl)): { startSec: number; endSec: number; why: string }[] {
  return cues.filter((c) => c.hero && c.layer === "transient")
    .map((c) => ({ startSec: r4(Math.max(0, c.contactSec - ACTION_TUNING.silenceBeforeHeroSec)), endSec: c.contactSec, why: `silence before the hero hit (${c.shotId})` }))
    .filter((d) => d.endSec - d.startSec > 0.05);
}

/** Where one hit layer's sound comes from: a bank file (present AND source recorded), else the layer's synth. */
export type HitSource = { kind: "file"; path: string; gainDb: number; onsetSec?: number } | { kind: "synth"; lavfi: string; gainDb: number; reason: string };

/** A bank file's layer fades out over its last this-many seconds where it is trimmed (no click). */
export const FILE_TRIM_FADE_SEC = 0.05;

/**
 * Where a layer's audio really starts on the film timeline and how much of it plays, so its transient lands on the
 * contact. A synth is built aligned (cue as is). A file starts onsetSec before the contact (an impact file's transient
 * at onsetSec; a whoosh file's peak / end at onsetSec, default: the cue's lead, the file's first `lead` seconds). Pure.
 */
export function hitPlacement(cue: HitCue, source: HitSource): { startSec: number; durSec: number; fadeOutSec: number } {
  if (source.kind === "synth") return { startSec: cue.startSec, durSec: cue.durSec, fadeOutSec: 0 };
  if (cue.layer === "whoosh") {
    const on = source.onsetSec ?? cue.durSec;
    return { startSec: r4(Math.max(0, cue.contactSec - on)), durSec: r4(Math.min(on, cue.contactSec)), fadeOutSec: 0 };
  }
  const on = Math.min(source.onsetSec ?? 0, cue.contactSec);
  return { startSec: r4(cue.contactSec - on), durSec: r4(on + cue.durSec), fadeOutSec: FILE_TRIM_FADE_SEC };
}

/**
 * Pick the layer's sound: the bank for (kind, layer), else the "any" bank for that layer, keeping only files that
 * exist and have a recorded source; one is chosen by hash(seed | shot | contact time | layer), so the same film always
 * gets the same sounds. No usable file -> the layer's synth (its small variation also from the hash).
 */
export function resolveHit(cue: HitCue, seed: string, env: NodeJS.ProcessEnv, exists: (p: string) => boolean = existsSync, bank: readonly HitBankEntry[] = HIT_BANK): HitSource {
  const h = seedHash(`${seed}|${cue.shotId}|${cue.contactSec.toFixed(3)}|${cue.layer}`);
  const usable = (k: HitKind | "any") => bank.filter((e) => e.kind === k && e.layer === cue.layer && e.source !== null && exists(join(sfxDir(env), e.file)));
  const own = usable(cue.kind);
  const pool = own.length ? own : usable("any");
  if (pool.length) {
    const e = pool[h % pool.length]!;
    return { kind: "file", path: join(sfxDir(env), e.file), gainDb: Math.round((cue.gainDb + (e.gainDb ?? 0)) * 100) / 100, ...(e.onsetSec !== undefined ? { onsetSec: e.onsetSec } : {}) };
  }
  const listed = bank.some((e) => (e.kind === cue.kind || e.kind === "any") && e.layer === cue.layer && e.source !== null);
  return { kind: "synth", lavfi: synthHit(cue.layer, cue.kind, cue.durSec, h % 3), gainDb: cue.gainDb, reason: listed ? `no usable ${cue.kind}/${cue.layer} file (missing or no source recorded)` : `no ${cue.kind}/${cue.layer} bank` };
}
