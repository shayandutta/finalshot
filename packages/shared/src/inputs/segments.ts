/**
 * WORKFLOWS_PLAN §4h-3 (Phase 6d): which parts of the user's real video stay REAL. The opening segment runs from the start
 * to a cut point near the target length; the closing segment from a cut point near the end. A cut point is a scene cut
 * or the middle of a pause in the speech (a sentence end): never mid-word. The user can drag the in/out points on the
 * plan card. Measurements come from ffmpeg (scene detection + silencedetect, run locally, $0). Pure.
 */
export interface Measured { durationSec: number; sceneCuts: number[]; silences: { startSec: number; endSec: number }[] }
export interface RealSegment { inSec: number; outSec: number; reason: string }

/** A reference-video analysis's shots (durations, in order) -> the scene-cut times between them. */
export function sceneCutsFromShots(shots: { durationSec: number }[]): number[] {
  let t = 0;
  return shots.slice(0, -1).map((s) => +(t += s.durationSec).toFixed(3));
}

/** The cut points: scene cuts, and the middle of every pause of at least 0.25 s. */
export function cutPoints(m: Measured): { sec: number; kind: "scene" | "pause" }[] {
  const pauses = m.silences.filter((s) => s.endSec - s.startSec >= 0.25).map((s) => ({ sec: (s.startSec + s.endSec) / 2, kind: "pause" as const }));
  return [...m.sceneCuts.map((sec) => ({ sec, kind: "scene" as const })), ...pauses].sort((a, b) => a.sec - b.sec);
}

/** True when `sec` falls inside speech (not in a pause): a cut there would be mid-word. */
export function midWord(m: Measured, sec: number): boolean {
  if (!m.silences.length) return false;
  return !m.silences.some((s) => sec >= s.startSec - 0.05 && sec <= s.endSec + 0.05);
}

/**
 * The opening (from 0) and, when asked, the closing segment (to the end). Each ends/starts on the cut point nearest its
 * target length, preferring a scene cut within 0.5 s of a pause; never inside a word; at least 1.5 s each, and they never
 * overlap. Undefined when the video is too short to give a segment of at least 1.5 s.
 */
export function pickSegments(m: Measured, opts: { openingSec: number; closingSec?: number }): { opening?: RealSegment; closing?: RealSegment } {
  const pts = cutPoints(m).filter((p) => !midWord(m, p.sec) || p.kind === "scene");
  const nearest = (target: number, lo: number, hi: number) => pts.filter((p) => p.sec >= lo && p.sec <= hi).sort((a, b) => Math.abs(a.sec - target) - Math.abs(b.sec - target) || (a.kind === "scene" ? -1 : 1))[0];
  const out: { opening?: RealSegment; closing?: RealSegment } = {};
  const o = nearest(opts.openingSec, 1.5, m.durationSec - (opts.closingSec ? 1.5 : 0));
  if (o) out.opening = { inSec: 0, outSec: +o.sec.toFixed(3), reason: `${o.kind === "scene" ? "a scene cut" : "a pause in the speech"} at ${o.sec.toFixed(2)} s (target ${opts.openingSec} s)` };
  else if (m.durationSec >= 1.5 && !m.silences.length) out.opening = { inSec: 0, outSec: +Math.min(opts.openingSec, m.durationSec).toFixed(3), reason: "no scene cut or speech: cut at the target length" };
  if (opts.closingSec) {
    const from = (out.opening?.outSec ?? 0) + 1.5;
    const c = nearest(m.durationSec - opts.closingSec, from, m.durationSec - 1.5);
    if (c) out.closing = { inSec: +c.sec.toFixed(3), outSec: +m.durationSec.toFixed(3), reason: `${c.kind === "scene" ? "a scene cut" : "a pause in the speech"} at ${c.sec.toFixed(2)} s (target ${opts.closingSec} s before the end)` };
  }
  return out;
}
