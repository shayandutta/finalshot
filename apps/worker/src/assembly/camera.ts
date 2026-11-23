/**
 * Part 8 kinetic camera, the editor's (POST) moves: ffmpeg filters on one EDL entry's frames, $0, no model.
 * - crash zoom in / out: a fast eased scale ramp (CRASH_ZOOM_SEC), cut from a 2x source so the zoomed frames keep detail;
 * - dolly-zoom feel: a slow zoom-out over the whole shot against the clip's push-in (the generation pushes in, the crop
 *   pulls out: the subject holds its size while the background stretches);
 * - handheld: a small, smoothed pseudo-random translate + rotate (three sines per axis, phases from the shot id), on an
 *   overscanned frame so no edge shows.
 * Whip pan (the Part 3 transition) and hyperlapse (the Part 2 speed change) reuse what exists.
 * Pure string builders; editor.ts puts them in the cut's filter graph.
 */
import type { PostCamera } from "@frameloop/shared";

export type { PostCamera };
/** A crash zoom's ramp: 0.25 s (6 film frames at 24 fps). */
export const CRASH_ZOOM_SEC = 0.25;
/** How far a crash zoom goes (1.6x), and the dolly-zoom feel's counter-zoom (from 1.3x back to 1x). */
export const CRASH_ZOOM = 1.6;
export const DOLLY_ZOOM = 1.3;
/** Where in the shot the crash zoom starts (share of its on-screen length): in near the end, out early. */
const CRASH_AT: Record<"crash_zoom_in" | "crash_zoom_out", number> = { crash_zoom_in: 0.6, crash_zoom_out: 0.3 };
/** Handheld: overscan, the largest translate (share of the frame) and roll (radians, ~0.4 degrees). */
export const HANDHELD_OVERSCAN = 1.1;
const HANDHELD_SHIFT = 0.015;
const HANDHELD_ROLL = 0.007;

/** One entry's POST move, timed in seconds from the entry's first on-screen frame. peakSec = the hit (sound sync). */
export interface EntryCamera { kind: PostCamera; startSec: number; endSec: number; peakSec?: number; seed?: number }

const r4 = (v: number) => Math.round(v * 1e4) / 1e4;

/** When a POST move runs inside an entry of `sec` on screen. Big moves name their peak; handheld has none. Pure. */
export function cameraTiming(kind: PostCamera, sec: number, seed?: number): EntryCamera {
  if (kind === "crash_zoom_in" || kind === "crash_zoom_out") {
    const r = Math.min(CRASH_ZOOM_SEC, sec);
    const start = Math.max(0, Math.min(sec * CRASH_AT[kind], sec - r));
    return { kind, startSec: r4(start), endSec: r4(start + r), peakSec: r4(start + r) };
  }
  if (kind === "dolly_zoom") return { kind, startSec: 0, endSec: r4(sec), peakSec: r4(sec / 2) };
  return { kind, startSec: 0, endSec: r4(sec), ...(seed !== undefined ? { seed } : {}) };
}

/** A stable small seed from a shot id (handheld phases). */
export function seedOf(id: string): number {
  let h = 2166136261;
  for (const c of id) h = Math.imul(h ^ c.charCodeAt(0), 16777619) >>> 0;
  return h;
}

const even = (v: number) => Math.max(2, Math.round(v / 2) * 2);
/** The size the entry is scaled to before its move: 2x for zooms (detail for the crop), overscan for handheld. */
export function cameraSource(cam: EntryCamera | undefined, W: number, H: number): { width: number; height: number } {
  if (!cam) return { width: W, height: H };
  if (cam.kind === "handheld") return { width: even(W * HANDHELD_OVERSCAN), height: even(H * HANDHELD_OVERSCAN) };
  return { width: W * 2, height: H * 2 };
}

/** An eased ramp (smoothstep) from `a` to `b` between film frames f0 and f1, as an ffmpeg expression in `v`. */
function easeExpr(v: string, f0: number, f1: number, a: number, b: number): string {
  const p = `clip((${v}-${f0})/${Math.max(1, f1 - f0)},0,1)`;
  return `${a}+(${r4(b - a)})*${p}*${p}*(3-2*${p})`;
}

/** Three sines (smoothed pseudo-random wobble in -1..1) with frequencies and phases from the seed. */
function wobble(seed: number, k: number): string {
  const rnd = (i: number) => ((Math.imul(seed ^ (k * 0x9e3779b1 + i * 0x85ebca6b), 0x27d4eb2f) >>> 0) % 10000) / 10000;
  const f = [0.6 + 0.4 * rnd(1), 1.3 + 0.5 * rnd(2), 2.5 + 0.7 * rnd(3)];
  const ph = [rnd(4), rnd(5), rnd(6)].map((x) => r4(x * 2 * Math.PI));
  return `(sin(${r4(2 * Math.PI * f[0]!)}*t+${ph[0]})+0.5*sin(${r4(2 * Math.PI * f[1]!)}*t+${ph[1]})+0.25*sin(${r4(2 * Math.PI * f[2]!)}*t+${ph[2]}))/1.75`;
}

/**
 * The filter chain that applies the move to an entry already scaled to cameraSource() at `fps`, with timestamps from 0;
 * output W x H. Pure.
 */
export function cameraFilter(cam: EntryCamera, W: number, H: number, fps: number): string {
  if (cam.kind === "handheld") {
    const s = cam.seed ?? 1;
    const dx = r4(HANDHELD_SHIFT * W), dy = r4(HANDHELD_SHIFT * H);
    return [
      `rotate=a='${HANDHELD_ROLL}*${wobble(s, 3)}':ow=iw:oh=ih:c=black`,
      `crop=${W}:${H}:x='(iw-${W})/2+${dx}*${wobble(s, 1)}':y='(ih-${H})/2+${dy}*${wobble(s, 2)}'`,
    ].join(",");
  }
  const f0 = Math.round(cam.startSec * fps), f1 = Math.round(cam.endSec * fps);
  const [a, b] = cam.kind === "crash_zoom_in" ? [1, CRASH_ZOOM] : cam.kind === "crash_zoom_out" ? [CRASH_ZOOM, 1] : [DOLLY_ZOOM, 1];
  // zoompan, one output frame per input frame; `on` = the output frame number; centred crop of the 2x source
  return `zoompan=z='${easeExpr("on", f0, f1, a, b)}':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=1:s=${W}x${H}:fps=${fps}`;
}
