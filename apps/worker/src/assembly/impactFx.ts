/**
 * Action motion item 5 (docs/ACTION_MOTION_PLAN.md, the research report's "Impact effects"): on each contact moment
 * (edl.contacts), behind ACTION_FX=1, the cut adds
 * - a shake spike with exponential decay and a ~8 % zoom punch (one zoompan: x / y / zoom are per-frame expressions;
 *   the shake lives inside the punch's crop margin, so no edge ever shows),
 * - a 1-2 frame white flash (eq brightness, per frame),
 * - a ~0.15 s chromatic split (rgbashift: red one way, blue the other),
 * - a vignette pulse (vignette eval=frame).
 * The film's hero hit gets the strongest version; others scale with the contact's strength. After the render, ffmpeg's
 * photosensitivity filter reads the film (bypass: it changes nothing) and the result is recorded and logged.
 * $0: ffmpeg only. Pure string builders + one checker; editor.ts puts the filters in the cut's graph.
 *
 * Every number in IMPACT is TUNING (the report: "shake decay constants, flash-frame lengths ... not found"): start
 * values to calibrate by eye on real clips, NOT MEASURED.
 */
import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import type { FilmContact } from "@frameloop/shared";
import { entryFrames, FILM_FPS, type Edl } from "./edl";

const run = promisify(execFile);

export const IMPACT = {
  zoom: 0.08, // TUNING: the zoom punch at full strength (report: "about 8 %")
  zoomDecaySec: 0.25, // TUNING: the punch's decay constant
  shake: 0.02, // TUNING: the shake's peak offset, share of the frame (kept inside the punch's crop margin)
  shakeDecaySec: 0.12, // TUNING: the shake's decay constant (faster than the punch: the margin always holds it)
  shakeHz: [13, 11] as const, // TUNING: x / y shake frequencies
  flash: 0.5, // TUNING: the flash's eq brightness at full strength (1 = pure white): bright, not a full white frame
  flashFrames: { hero: 2, other: 1 }, // report: "a 1-2 frame white flash"
  splitSec: 0.15, // report: "0.15 s rgbashift"
  splitPx: 0.006, // TUNING: the chromatic split, share of the frame width
  vignette: 0.55, // TUNING: the vignette pulse's extra lens angle (radians) at full strength
  vignetteDecaySec: 0.2, // TUNING
  vignetteSec: 0.6, // how long the pulse filter runs (it has decayed to ~5 % by then)
} as const;

/** ACTION_FX=1 turns the impact effects on (off by default). */
export function actionFxEnabled(env: Record<string, string | undefined>): boolean {
  return env.ACTION_FX === "1";
}

/** How hard a contact's effects are, 0.55-1: the hero hit is 1; others scale with the measured strength. Pure. */
export function impactStrength(c: Pick<FilmContact, "strength" | "hero">): number {
  if (c.hero) return 1;
  return Math.round((0.55 + 0.35 * Math.max(0, Math.min(1, c.strength))) * 1000) / 1000;
}

/** One entry's impact: the contact's on-screen frame inside the entry (from its first frame) and its strength. */
export interface EntryImpact { frame: number; k: number; hero: boolean }

/**
 * Each EDL entry's impact (undefined = none): the entry's contactSec moved to its own on-screen film frames (after a
 * speed change), with the strength / hero from edl.contacts. A contact outside the entry's frames is skipped. Pure.
 */
export function entryImpacts(edl: Edl): (EntryImpact | undefined)[] {
  const { frames } = entryFrames(edl);
  return edl.entries.map((e, i) => {
    if (e.kind || e.contactSec === undefined) return undefined;
    const c = edl.contacts?.find((x) => x.shotId === e.shotId);
    if (!c) return undefined;
    const frame = Math.round(((e.contactSec - e.inSec) / (e.speed ?? 1)) * FILM_FPS);
    if (frame < 0 || frame >= frames[i]!) return undefined;
    return { frame, k: impactStrength(c), hero: !!c.hero };
  });
}

const r4 = (v: number) => Math.round(v * 1e4) / 1e4;

/**
 * The filter chain for one entry's impact, on an entry already at W x H, `fps`, timestamps from 0 (frame n = the
 * entry's n-th on-screen frame). Ends with a comma, ready to splice into the entry's chain. Pure.
 */
export function impactFilter(imp: EntryImpact, W: number, H: number, fps = FILM_FPS): string {
  const f = imp.frame, k = imp.k;
  // decay envelope from the contact frame on (0 before it), in output frames `on`
  const env = (tauSec: number, v = "on") => `if(gte(${v},${f}),exp(-(${v}-${f})/${r4(tauSec * fps)}),0)`;
  const zoom = `1+${r4(IMPACT.zoom * k)}*${env(IMPACT.zoomDecaySec)}`;
  const [hx, hy] = IMPACT.shakeHz;
  const ax = r4(IMPACT.shake * k * W), ay = r4(IMPACT.shake * k * H);
  const wx = r4((2 * Math.PI * hx) / fps), wy = r4((2 * Math.PI * hy) / fps);
  const x = `iw/2-(iw/zoom/2)+${ax}*${env(IMPACT.shakeDecaySec)}*sin(${wx}*(on-${f}))`;
  const y = `ih/2-(ih/zoom/2)+${ay}*${env(IMPACT.shakeDecaySec)}*cos(${wy}*(on-${f}))`;
  const flashN = imp.hero ? IMPACT.flashFrames.hero : IMPACT.flashFrames.other;
  const b = r4(IMPACT.flash * k);
  // the second flash frame (hero only) at half brightness: a fast fall, not a strobe
  const flash = flashN > 1 ? `${b}*(eq(n,${f})+0.5*eq(n,${f + 1}))` : `${b}*eq(n,${f})`;
  const split = Math.max(1, Math.round(IMPACT.splitPx * k * W));
  const splitN = Math.max(1, Math.round(IMPACT.splitSec * fps));
  const vigN = Math.max(1, Math.round(IMPACT.vignetteSec * fps));
  return [
    `zoompan=z='${zoom}':x='${x}':y='${y}':d=1:s=${W}x${H}:fps=${fps}`,
    `eq=brightness='${flash}':eval=frame:enable='between(n,${f},${f + flashN - 1})'`,
    `rgbashift=rh=${-split}:bh=${split}:enable='between(n,${f},${f + splitN - 1})'`,
    `vignette=angle='0.05+${r4(IMPACT.vignette * k)}*${env(IMPACT.vignetteDecaySec, "n")}':eval=frame:enable='between(n,${f},${f + vigN - 1})'`,
    "setsar=1,format=yuv420p,setpts=PTS-STARTPTS,",
  ].join(",");
}

/** What the photosensitivity check found on a film (recorded on the job; never fails the film). */
export interface PhotosensitivityRecord {
  checked: boolean;
  frames: number; // frames read
  flaggedFrames: number; // frames over ffmpeg's threshold (badness > 100 %)
  maxPct: number; // the highest badness, % of ffmpeg's threshold
  nearContacts: number; // flagged frames within NEAR_CONTACT_SEC of a contact (the effects' own flashes)
  firstFlaggedSec?: number;
  reason?: string; // why the check did not run
}
/** Flagged frames this close to a contact count as the impact effects' own. */
export const NEAR_CONTACT_SEC = 0.5;

/** ffmpeg photosensitivity (verbose) prints "badness: a -> b / c ( P% - OK|EXCEEDED)" lines; per-frame % out. Pure. */
export function parsePhotosensitivity(log: string): number[] {
  // the filter prints nothing on some frames (a still frame), so each line is paired with the frame showinfo prints
  // right after it (showinfo follows photosensitivity in the chain); a frame without a line reads 0 %
  const out: number[] = [];
  let pending: number | undefined;
  let sawInfo = false;
  for (const line of log.split(/\r?\n/)) {
    const b = /badness:\s*\d+\s*->\s*\d+\s*\/\s*\d+\s*\(\s*(\d+(?:\.\d+)?)%/.exec(line);
    if (b) { if (!sawInfo && pending !== undefined) out.push(pending); pending = Number(b[1]); continue; }
    const n = /showinfo.*\sn:\s*(\d+)\s/.exec(line);
    if (n) { sawInfo = true; out[Number(n[1])] = pending ?? 0; pending = undefined; }
  }
  if (!sawInfo && pending !== undefined) out.push(pending); // no showinfo lines: one entry per badness line
  return Array.from(out, (v) => v ?? 0);
}

/** The record from per-frame badness % and the contacts' film seconds. Pure. */
export function photosensitivityRecord(pcts: number[], contactsSec: number[], fps = FILM_FPS): PhotosensitivityRecord {
  const flagged = pcts.map((p, i) => (p > 100 ? i : -1)).filter((i) => i >= 0);
  const near = flagged.filter((i) => contactsSec.some((c) => Math.abs(i / fps - c) <= NEAR_CONTACT_SEC));
  return {
    checked: true, frames: pcts.length, flaggedFrames: flagged.length, maxPct: pcts.length ? Math.max(...pcts) : 0, nearContacts: near.length,
    ...(flagged.length ? { firstFlaggedSec: Math.round((flagged[0]! / fps) * 1000) / 1000 } : {}),
  };
}

/**
 * Run ffmpeg's photosensitivity filter over a film (read only: bypass=1, at 320 px wide to keep it quick) and record
 * which frames it flags. A failure to run is recorded, never thrown.
 */
export async function checkPhotosensitivity(film: Buffer, contactsSec: number[]): Promise<PhotosensitivityRecord> {
  const dir = await mkdtemp(join(tmpdir(), "frameloop-photo-"));
  try {
    const f = join(dir, "film.mp4");
    await writeFile(f, film);
    const { stderr } = await run("ffmpeg", ["-hide_banner", "-nostats", "-loglevel", "verbose", "-i", f, "-an", "-vf", "scale=320:-2,photosensitivity=bypass=1,showinfo", "-f", "null", "-"], { maxBuffer: 64 << 20 });
    const pcts = parsePhotosensitivity(stderr);
    if (!pcts.length) return { checked: false, frames: 0, flaggedFrames: 0, maxPct: 0, nearContacts: 0, reason: "ffmpeg printed no photosensitivity lines (filter missing?)" };
    return photosensitivityRecord(pcts, contactsSec);
  } catch (err) {
    return { checked: false, frames: 0, flaggedFrames: 0, maxPct: 0, nearContacts: 0, reason: `photosensitivity check failed: ${(err as Error).message.slice(0, 200)}` };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
