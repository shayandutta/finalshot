import { ACTION_TUNING, type ActionBeat, type ContactMoment, type ContactPlan, findContact, type FilmContact, type Intensity, bridgeMaxSec, CAMERA_LIBRARY, HYPERLAPSE_SPEED, isAnchorLocked, isBridged, isPostCamera, type CameraPreset, type Transition as SharedTransition } from "@frameloop/shared";
import { cameraTiming, seedOf, type EntryCamera } from "./camera";

/**
 * Editor pass (docs/EDITOR_PASS.md, approved with changes 2026-11-22): the edit decision list (EDL)
 * and the pure logic behind it. Code builds the EDL from the plan and from measurements; no LLM call,
 * so the same clips always give the same EDL. Measuring (ffmpeg) lives in measure.ts, cutting in editor.ts.
 */

/** How an entry starts. whip_pan / object_wipe (Part 3) overlap the two shots like a dissolve. */
export type CutIn = "hard" | "fade_in" | "dissolve" | "whip_pan" | "object_wipe" | "flash" | "dip";
/**
 * WORKFLOWS_PLAN §4c switch cuts (made in the edit, $0): "flash" = a snap's burst of white light on the cut, "dip" = a
 * blink's dark frames. Both are hard cuts (no overlap): the outgoing shot ramps to the colour over its last frames and
 * the incoming one ramps back from it, so the cut itself lands on the brightest / darkest frame.
 */
export const SWITCH_CUTS: readonly CutIn[] = ["flash", "dip"];
export const SWITCH_CUT_FRAMES = { out: 2, in: 3 } as const;
export const switchCutColour = (c: CutIn): "white" | "black" => (c === "flash" ? "white" : "black");
export type WipeStyle = "page" | "curtain" | "shape";
export type Transition = SharedTransition; // Part 3 + the portal film's world_swap (packages/shared TRANSITIONS)
export interface EdlEntry {
  shotId: string;
  inSec: number; outSec: number; // within the clip (source seconds), after handles
  cutIn: CutIn; // how this shot starts
  cutInSec?: number; // fade / dissolve / whip / wipe length
  reason: string; // "window 0.42-3.92 s, score 0.61 (min SSIM 0.58, motion 0.9%)", ...
  score?: number; // the window score (0 = no window passed the rules)
  // Part 2 / Part 3 (all optional; an EDL without them cuts exactly as before)
  clip?: number; // which input clip (default: the entry's own index)
  kind?: "cold_open" | "bridge" | "end_card"; // a cold-open flash, a morph bridge, the end card (no clip)
  speed?: number; // speed change (0.5 = half speed): on screen (outSec - inSec) / speed
  silence?: boolean; // a silence beat: no sound under this entry
  wipe?: WipeStyle; // object_wipe: which template
  card?: { text?: string }; // end_card: its one line
  // Part 8 (optional)
  camera?: EntryCamera; // an editor camera move on this entry (crash zoom, dolly-zoom feel, handheld)
  overlay?: { text: string }; // a text overlay over this entry (social format)
  // action motion (optional): the measured contact moment, in the clip's own (source) seconds, inside [inSec, outSec)
  contactSec?: number;
}
/** Part 8 sound sync: where a big camera move peaks, in film seconds (Part 5 music snaps its hits to these). */
export interface CameraPeak { shotId: string; move: CameraPreset; filmSec: number }
export interface Edl {
  entries: EdlEntry[];
  fadeOutSec: number;
  look: { heroShotId: string; grade: string; grain: number; letterbox?: "2.39:1"; match?: number };
  plannedSec?: number; // the planned total (sum of the planned shot lengths)
  filmSec?: number; // the cut's length (frames / 24): within ±TOTAL_TOLERANCE_SEC of plannedSec
  peaks?: CameraPeak[]; // Part 8: big-move peaks in film time (set only when the film has a big move)
  contacts?: FilmContact[]; // action motion: measured contact moments in film time (set only when a shot has one)
  grammar?: { rolls?: GrammarRoll[]; payoffHoldSec?: number; lengths?: { shotId: string; cutSec: number; why: string }[] }; // commercial edit grammar (grammar.ts): set only when it changed something
}
/** Commercial edit grammar: one cut moved as a roll edit (frames: + = later; 0 = already there or not allowed). */
export interface GrammarRoll { from: string; to: string; kind: "reaction" | "j_cut" | "l_cut"; frames: number; slip?: boolean; why: string }

/** Wan clips are 81 frames at 16 fps (5 s); shots are <= 4 s so every clip keeps a 1 s handle (§2, revised). */
export const HANDLE_SEC = 1;
export const MAX_SHOT_SEC = 4;
/** Only the payoff shot may use the full clip (up to 5 s). */
export const PAYOFF_MAX_SEC = 5;
/**
 * Model-agnostic clip lengths (action motion, docs/ACTION_MOTION_PLAN.md item 2): the constants above are Wan's (81
 * frames at 16 fps = 5.0625 s); the rules derive from each clip's real length so Veo's 4 / 6 / 8 s clips and 24 fps
 * clips cut the same way. On a Wan clip both give exactly the old values (1 s handle, a 5 s payoff).
 * The handle: a fifth of the clip, at most HANDLE_SEC (Wan 5.06 s -> 1 s, Veo 4 s -> 0.8 s, Veo 8 s -> 1 s).
 */
export function handleSec(clipSec: number): number {
  return Math.min(HANDLE_SEC, Math.max(0, clipSec) / 5);
}
/** The payoff may use its whole clip in whole seconds, never less than PAYOFF_MAX_SEC (Wan 5.06 s -> 5 s, Veo 8 s -> 8 s). */
export function payoffMaxSec(clipSec: number): number {
  return Math.max(PAYOFF_MAX_SEC, Math.floor(clipSec + 1e-6));
}
/** Every frame of the window must stay this close to the keyframe (SSIM at 256x256 gray, §2). */
export const SSIM_FLOOR = 0.35;
/**
 * Motion band, % mean absolute luma difference per frame step at 64x36. Below the band = frozen,
 * above = a jump. Lower edge measured 2026-11-22 (out/streamB/motion.json, apps/worker/src/evals/editorRidge.ts):
 * the three Ridge Wan clips (16 fps) step 0.14-2.46 % (p10 0.17 / 0.26 / 0.89 per clip); the two
 * living stills (24 fps) step 0.03-0.33 % with medians 0.08 and 0.13. The upper edge (6 %) is NOT
 * MEASURED on a real glitch: it is a generous bound (2.4x the largest Wan step seen).
 */
export const MOTION_BAND: [number, number] = [0.15, 6];
/** §5 transitions. */
export const FADE_IN_SEC = 0.5;
export const FADE_OUT_SEC = 0.8;
export const DISSOLVE_SEC = 0.5;
export const AUDIO_XFADE_SEC = 0.03;
/** Part 3: a whip pan is ~0.3 s of fast pan + motion blur across the cut; an object wipe sweeps for 0.5 s. */
export const WHIP_SEC = 0.3;
export const WIPE_SEC = 0.5;
/** Part 2: a cold-open flash is 0.5 s of a later shot before shot 1. */
export const COLD_OPEN_SEC = 0.5;
/** Part 2 pacing floor (Shayan 2026-11-23): the editor never trims a shot below its planned length minus 0.5 s ... */
export const PACING_FLOOR_SEC = 0.5;
/** ... and may hold a clip's last frame for at most 0.5 s to reach it. */
export const MAX_HOLD_SEC = 0.5;
/** Entries that overlap the one before (cross-transitions). */
export const OVERLAP_CUTS: readonly CutIn[] = ["dissolve", "whip_pan", "object_wipe"];
const OVERLAP_DEFAULT: Record<string, number> = { dissolve: 0.5, whip_pan: WHIP_SEC, object_wipe: WIPE_SEC };
/** §3: the film stays within ±0.5 s of the planned total. */
export const TOTAL_TOLERANCE_SEC = 0.5;
export const FILM_FPS = 24;

/** Per-frame motion: mean absolute luma difference to the previous frame, in % of full scale. motion[0] = 0. */
export function frameMotion(frames: Uint8Array[]): number[] {
  return frames.map((f, i) => {
    if (i === 0) return 0;
    const p = frames[i - 1]!;
    let s = 0;
    for (let k = 0; k < f.length; k++) s += Math.abs(f[k]! - p[k]!);
    return (s / f.length / 255) * 100;
  });
}

/**
 * Frames the clip check flagged as drift. The clip check (applyKeyframeCheck) flags a whole clip whose
 * LAST frame matches its keyframe below LAST_FRAME_DRIFT; inside a flagged clip, the drifted frames are
 * every frame from the first one that falls below that threshold. An unflagged clip has none.
 */
export function driftFrames(ssim: number[], clipFlagged: boolean, threshold: number): boolean[] {
  if (!clipFlagged) return ssim.map(() => false);
  const first = ssim.findIndex((s) => s < threshold);
  return ssim.map((_, i) => first >= 0 && i >= first);
}

export interface ClipMeasure {
  fps: number; // the clip's own frame rate (Wan: 16)
  motion: number[]; // per frame (frameMotion)
  ssim: number[]; // per frame, to the shot's keyframe
  drift?: boolean[]; // per frame (driftFrames)
}
export interface Window { start: number; frames: number; inSec: number; outSec: number; score: number; minSsim: number; motion: number; inBand: number; broken?: string }

const round = (v: number, d = 2) => Math.round(v * 10 ** d) / 10 ** d;

/** Score one window: share of frame steps inside the motion band × the minimum SSIM; 0 if any frame breaks a rule. */
export function scoreWindow(m: ClipMeasure, start: number, frames: number): Window {
  const end = start + frames; // exclusive
  const ssim = m.ssim.slice(start, end);
  const minSsim = ssim.length ? Math.min(...ssim) : 0;
  const steps = m.motion.slice(start + 1, end); // the steps inside the window
  const inBand = steps.length ? steps.filter((x) => x >= MOTION_BAND[0] && x <= MOTION_BAND[1]).length / steps.length : 0;
  const motion = steps.length ? steps.reduce((a, b) => a + b, 0) / steps.length : 0;
  const base = { start, frames, inSec: start / m.fps, outSec: end / m.fps, minSsim, motion, inBand };
  const below = ssim.findIndex((s) => s < SSIM_FLOOR);
  if (below >= 0) return { ...base, score: 0, broken: `frame ${start + below} SSIM ${round(ssim[below]!)} < ${SSIM_FLOOR}` };
  const drifted = (m.drift ?? []).slice(start, end).findIndex(Boolean);
  if (drifted >= 0) return { ...base, score: 0, broken: `frame ${start + drifted} flagged as drift` };
  return { ...base, score: inBand * minSsim };
}

/**
 * The best contiguous window of `lengthSec` inside the clip (highest score, earliest on a tie). When no
 * window passes the rules, the clip's start (it begins on its keyframe) is kept and the reason says why.
 */
export function bestWindow(m: ClipMeasure, lengthSec: number): Window & { reason: string } {
  const total = m.ssim.length;
  const frames = Math.min(total, Math.max(1, Math.round(lengthSec * m.fps)));
  let best: Window | null = null;
  let firstBroken: Window | null = null;
  for (let s = 0; s + frames <= total; s++) {
    const w = scoreWindow(m, s, frames);
    if (w.broken && !firstBroken) firstBroken = w;
    if (!w.broken && (!best || w.score > best.score + 1e-9)) best = w;
  }
  const fmt = (w: Window) => `window ${w.inSec.toFixed(2)}-${w.outSec.toFixed(2)} s, score ${w.score.toFixed(2)} (min SSIM ${w.minSsim.toFixed(2)}, motion ${w.motion.toFixed(1)}%, ${Math.round(w.inBand * 100)}% of steps in band)`;
  if (best) return { ...best, reason: fmt(best) };
  const start = scoreWindow(m, 0, frames);
  return { ...start, score: 0, reason: `${fmt({ ...start, score: 0 })}; no window passes (${firstBroken?.broken ?? "too short"}), kept the clip's start` };
}

export interface ShotPlan {
  id: string;
  plannedSec: number; // the plan's durationSec
  clipSec: number; // what the clip really holds
  payoff?: boolean; // the hero shot (the payoff beat, importance 3); else the last shot
  timePasses?: boolean; // the plan says time passes before this shot -> dissolve into it (§5)
  continues?: boolean; // the plan says this shot picks up the previous one's action -> the previous shot is cut on action (§2)
  cutSec?: number; // Part 2 rhythm: the planned on-screen length when shorter than the clip (acceleration, 0.5 s flash)
  speed?: number; // Part 2: speed change in the edit (0.5 = half speed)
  silence?: boolean; // Part 2: a silence beat
  transitionOut?: Transition; // Part 3: how this shot hands over to the next one
  wipe?: WipeStyle;
  camera?: CameraPreset[]; // Part 8: the shot's camera moves (spec.move + spec.move2); the editor makes the POST ones
  // action motion (optional, from spec.contact / spec.beat / spec.intensity): an action shot keeps its contact moment
  contact?: ContactPlan;
  beat?: ActionBeat;
  intensity?: Intensity;
  // commercial edit grammar (optional, grammar.ts): a reaction shot / an insert; buildEdl itself never reads it
  role?: "reaction" | "insert";
}

/**
 * Cut on action (§2, PHASE 4): when the next shot continues this one, this shot's window ends at its motion
 * peak near the tail instead of the default window end. Candidate ends lie within one handle (HANDLE_SEC) of
 * the default end, inside the clip; the window keeps its length and must still pass the rules (SSIM floor,
 * no drift). The peak is the largest frame step into the window's last frame; a tie goes to the end nearest
 * the default. null = no candidate passes (the default window is kept).
 */
export function cutOnAction(m: ClipMeasure, w: Pick<Window, "start" | "frames">, limits?: { maxStart: number; minEnd: number }): { start: number; end: number; peak: number } | null {
  const total = m.ssim.length;
  const handle = Math.round(handleSec(total / m.fps) * m.fps);
  const def = w.start + w.frames; // exclusive
  let best: { start: number; end: number; peak: number } | null = null;
  for (let e = Math.max(w.frames, def - handle); e <= Math.min(total, def + handle); e++) {
    // action motion: a window that must keep its contact (+ the hold after it) never ends before it
    if (limits && (e - w.frames > limits.maxStart || e < limits.minEnd)) continue;
    const cand = scoreWindow(m, e - w.frames, w.frames);
    if (cand.broken) continue;
    const peak = m.motion[e - 1] ?? 0;
    if (!best || peak > best.peak + 1e-9 || (Math.abs(peak - best.peak) <= 1e-9 && Math.abs(e - def) < Math.abs(best.end - def))) best = { start: e - w.frames, end: e, peak };
  }
  return best;
}

/** The source frame the cut shows last for a window ending at outSec (what a continuing keyframe starts from). */
export function lastSourceFrame(outSec: number, fps: number): number {
  return Math.max(0, Math.ceil(outSec * fps - 1e-6) - 1);
}

/**
 * Action motion: the noise floor under the motion series before findContact (luma % per frame step). Every step below
 * it is raised to it, so a near-frozen clip (median ~0) never reads a tiny wobble as a perfect hit (strength 1): stream
 * A measured exactly that on a 0.1 px/s clip with raw flow. The floor is MOTION_BAND's lower edge, the measured frozen
 * edge (0.15 %, out/streamB/motion.json).
 */
export const CONTACT_MOTION_FLOOR = MOTION_BAND[0];

/** Action motion: a shot is an action shot when the plan gives it a contact or its intensity is fast. Pure. */
export function isActionShot(s: Pick<ShotPlan, "contact" | "intensity">): boolean {
  return !!s.contact; // Shayan 2026-11-25: a planned contact or named hit words (contactOf), never speed alone
}

/**
 * Where a window must sit to keep a contact at `contactSec` (source seconds): it starts on or before the contact's
 * frame and ends (exclusive, source frames) no earlier than the contact frame + ACTION_TUNING.holdAfterContactFrames
 * film frames of hold (in source frames: a speed change shows source time at 1/speed). Pure.
 */
export function contactLimits(m: Pick<ClipMeasure, "fps" | "ssim">, contactSec: number, speed = 1): { frame: number; minEnd: number } {
  const total = m.ssim.length;
  const frame = Math.min(total - 1, Math.max(0, Math.floor(contactSec * m.fps + 1e-6)));
  const hold = Math.ceil((ACTION_TUNING.holdAfterContactFrames / FILM_FPS) * speed * m.fps - 1e-6);
  return { frame, minEnd: Math.min(total, frame + 1 + hold) };
}

/**
 * The best window of `sec` (same score and rules as bestWindow: SSIM floor, no drift) among those that keep the contact
 * and its hold (contactLimits). None passes (the planned length is too short, or a rule breaks) -> no window, and the
 * reason says why: the caller keeps the plain best window (the rules and the pacing floor win). Pure.
 */
export function contactWindow(m: ClipMeasure, sec: number, contactSec: number, speed = 1): { window?: Window & { reason: string }; limits: { frame: number; minEnd: number }; reason: string } {
  const total = m.ssim.length;
  const frames = Math.min(total, Math.max(1, Math.round(sec * m.fps)));
  const limits = contactLimits(m, contactSec, speed);
  const at = `contact ${contactSec.toFixed(2)} s`;
  let best: Window | null = null;
  let broken: Window | null = null;
  for (let s = 0; s + frames <= total && s <= limits.frame; s++) {
    // the cut keeps exactly `sec` from the window start: it must reach the hold's end (half a source frame of slack)
    if ((s + 0.5) / m.fps + sec < limits.minEnd / m.fps - 1e-6) continue;
    const w = scoreWindow(m, s, frames);
    if (w.broken) { broken ??= w; continue; }
    if (!best || w.score > best.score + 1e-9) best = w;
  }
  if (!best) return { limits, reason: `${at} not kept (${broken?.broken ?? "the window is too short to hold it"}): kept the best window` };
  const fmt = `window ${best.inSec.toFixed(2)}-${best.outSec.toFixed(2)} s, score ${best.score.toFixed(2)} (min SSIM ${best.minSsim.toFixed(2)}, motion ${best.motion.toFixed(1)}%, ${Math.round(best.inBand * 100)}% of steps in band)`;
  return { window: { ...best, reason: fmt }, limits, reason: `${at} kept + ${ACTION_TUNING.holdAfterContactFrames} frames after it` };
}

/**
 * One shot's cut window: the best window (§2) of `sec` inside the clip, or (cutOnAction) the window ending at the
 * motion peak near the tail. The window is whole source frames; the cut keeps exactly `sec` of it.
 */
export function shotWindow(m: ClipMeasure, sec: number, opts: { cutOnAction?: boolean; fromStart?: boolean; atEnd?: boolean; contactSec?: number; speed?: number } = {}): { inSec: number; outSec: number; score: number; reason: string } {
  const clipEnd = m.ssim.length / m.fps;
  // portal film: the shot after a world swap / turn reveal starts on its first frame (the anchor-locked keyframe);
  // a world swap ends on its clip's last frame (the bridge starts there, or the anchor jumps)
  if (opts.fromStart || opts.atEnd) {
    const inSec = opts.fromStart ? 0 : Math.max(0, clipEnd - sec);
    const f0 = Math.round(inSec * m.fps), frames = Math.max(1, Math.round(Math.min(sec, clipEnd - inSec) * m.fps));
    const s = scoreWindow(m, Math.min(f0, Math.max(0, m.ssim.length - frames)), Math.min(frames, m.ssim.length));
    return { inSec: round(inSec, 4), outSec: round(Math.min(inSec + sec, clipEnd), 4), score: s.score, reason: opts.fromStart ? "anchor lock: starts on its first frame (the anchor-locked keyframe)" : "world swap: ends on the clip's last frame (the anchor holds still into the next world)" };
  }
  const best = bestWindow(m, sec);
  // action motion: the window keeps the contact and the hold after it (Jackie Chan: let the hit land), within the rules
  const cw = opts.contactSec !== undefined ? contactWindow(m, sec, opts.contactSec, opts.speed) : undefined;
  const w = cw?.window ? { ...cw.window, reason: `${cw.window.reason}; ${cw.reason}` } : cw ? { ...best, reason: `${best.reason}; ${cw.reason}` } : best;
  const plain = { inSec: round(w.inSec, 4), outSec: round(Math.min(w.inSec + sec, clipEnd), 4), score: w.score, reason: w.reason };
  if (!opts.cutOnAction) return plain;
  const c = cutOnAction(m, w, cw?.window ? { maxStart: cw.limits.frame, minEnd: cw.limits.minEnd } : undefined);
  if (!c) return { ...plain, reason: `${plain.reason}; cut on action: no window near the tail passes, kept the default end` };
  const outSec = Math.min(c.end / m.fps, clipEnd);
  const inSec = Math.max(0, outSec - sec);
  const s = scoreWindow(m, c.start, w.frames);
  return { inSec: round(inSec, 4), outSec: round(Math.min(inSec + sec, clipEnd), 4), score: s.score, reason: `${w.reason}; cut on action at ${outSec.toFixed(2)} s (motion peak ${c.peak.toFixed(2)}% at frame ${c.end - 1}; default end ${plain.outSec.toFixed(2)} s)` };
}

/**
 * A non-hero shot's on-screen length in seconds (whole film frames), as shotLengths gives it. Part 2 pacing floor:
 * the planned length, trimmed into the clip's handle only down to plannedSec - 0.5 s; a clip shorter than that is
 * held on its last frame for at most 0.5 s. A planned cutSec (a flash burst) is kept exactly. speed = the edit's
 * speed change (the clip lasts clipSec / speed on screen).
 */
export function plainShotSec(plannedSec: number, clipSec: number, opts: { cutSec?: number; speed?: number } = {}): number {
  const speed = opts.speed ?? 1;
  const screen = clipSec / speed;
  const sec = opts.cutSec !== undefined ? Math.min(opts.cutSec, screen)
    : Math.min(Math.max(plannedSec - PACING_FLOOR_SEC, Math.min(plannedSec, (clipSec - handleSec(clipSec)) / speed)), screen + MAX_HOLD_SEC);
  return Math.max(1, Math.floor(sec * FILM_FPS + 1e-6)) / FILM_FPS;
}

/** Part 3: the cross-transition INTO shot i (the previous shot's transitionOut; time passing = a dissolve). */
export function transitionInto(shots: Pick<ShotPlan, "timePasses" | "transitionOut">[], i: number): { cut: CutIn; frames: number } {
  if (i === 0) return { cut: "fade_in", frames: 0 };
  const out = shots[i - 1]!.transitionOut;
  // a world swap without its bridge cuts hard (on the beat): the anchor stays put, only the world jumps
  // WORKFLOWS_PLAN §4c: a snap = a white flash on the cut, a blink = a dark dip (phone_portal pushes in: a hard cut)
  const cut: CutIn = out === "snap_flash" ? "flash" : out === "blink" ? "dip" : out === "whip_pan" ? "whip_pan" : out === "object_wipe" ? "object_wipe" : isAnchorLocked(out) ? "hard" : shots[i]!.timePasses ? "dissolve" : "hard";
  return { cut, frames: OVERLAP_CUTS.includes(cut) ? Math.round(OVERLAP_DEFAULT[cut]! * FILM_FPS) : 0 };
}

/**
 * Each shot's cut length, in film frames (24 fps): the planned length capped at the clip minus its handle
 * (handleSec); the payoff (or the last shot) may use up to payoffMaxSec of its clip and takes
 * any shortfall, plus what the dissolves overlap, so the total stays on the plan (§3). `shortSec` > 0 when
 * the clips cannot reach the plan.
 */
export function shotLengths(shots: ShotPlan[]): { frames: number[]; dissolveFrames: number[]; plannedSec: number; filmSec: number; shortSec: number; heroIndex: number } {
  if (shots.length === 0) throw new Error("no shots");
  const hero = Math.max(0, shots.findIndex((s) => s.payoff));
  const heroIndex = shots.some((s) => s.payoff) ? hero : shots.length - 1;
  const F = (sec: number) => Math.max(1, Math.floor(sec * FILM_FPS + 1e-6));
  // overlaps: a dissolve where time passes, a whip pan / object wipe where the plan asks for one (Part 3)
  const dissolveFrames = shots.map((_, i) => transitionInto(shots, i).frames);
  const planned = (s: ShotPlan) => s.cutSec ?? s.plannedSec;
  const plannedSec = shots.reduce((a, s) => a + planned(s), 0);
  const frames = shots.map((s, i) => (i === heroIndex ? 0 : Math.round(plainShotSec(s.plannedSec, s.clipSec, { cutSec: s.cutSec, speed: s.speed }) * FILM_FPS)));
  const h = shots[heroIndex]!;
  const want = Math.round(plannedSec * FILM_FPS) - frames.reduce((a, b) => a + b, 0) + dissolveFrames.reduce((a, b) => a + b, 0);
  const hScreen = h.clipSec / (h.speed ?? 1);
  // the hero takes the rest, within its clip (+ the 0.5 s hold), never below its own pacing floor
  const hCap = F(h.cutSec ?? Math.min(payoffMaxSec(h.clipSec), hScreen + (planned(h) > hScreen ? MAX_HOLD_SEC : 0)));
  const hFloor = F(Math.min(h.cutSec ?? Math.max(1 / FILM_FPS, planned(h) - PACING_FLOOR_SEC), hCap / FILM_FPS));
  frames[heroIndex] = Math.max(1, hFloor, Math.min(want, hCap));
  const filmFrames = frames.reduce((a, b) => a + b, 0) - dissolveFrames.reduce((a, b) => a + b, 0);
  const filmSec = filmFrames / FILM_FPS;
  return { frames, dissolveFrames, plannedSec, filmSec, shortSec: Math.max(0, round(plannedSec - filmSec, 3)), heroIndex };
}

/** Part 2 / Part 3 structure options for buildEdl (all optional). */
export interface EdlOptions {
  /** a 0.5 s flash of a later shot before shot 1 */
  coldOpen?: { shotId: string };
  /** the end card: one line + the logo */
  endCard?: { text?: string; sec?: number };
  /** morph bridges (generated A-last-frame -> B-first-frame clips), by the shot they follow: clip index + length */
  bridges?: Map<string, { clip: number; sec: number }>;
  /** Part 8 social format: text lines over shots (by plan id) */
  overlays?: { shotId: string; text: string }[];
  /** WORKFLOWS_PLAN §4c: a transition film's world_swap whose bridge was not made (off, or failed its check) cuts with the
   * snap flash instead of a bare hard cut (the edit-side fallback, $0) */
  switchFallback?: "flash";
  /** the longest a bridge stays on screen (a transition film keeps its switch short: TRANSITION_BRIDGE_MAX_SEC) */
  bridgeMaxSec?: number;
}

/**
 * Part 8: a shot's camera moves as the editor sees them. Whip pan = the Part 3 whip-pan transition out of the shot
 * (unless it sets another); hyperlapse = the Part 2 speed change at x2 (unless it sets a speed). Pure.
 */
export function withCameraMoves<T extends Pick<ShotPlan, "camera" | "transitionOut" | "speed">>(s: T): T {
  const c = s.camera ?? [];
  return {
    ...s,
    ...(c.includes("whip_pan") && !s.transitionOut ? { transitionOut: "whip_pan" as const } : {}),
    ...(c.includes("hyperlapse") && s.speed === undefined ? { speed: HYPERLAPSE_SPEED } : {}),
  };
}

/** Build the EDL: lengths from the plan, windows from the measurements, cuts from the plan (§2-§5, Parts 2 + 3). */
export function buildEdl(input: (ShotPlan & { measure: ClipMeasure })[], look: Partial<Edl["look"]> = {}, opts: EdlOptions = {}): Edl {
  const shots = input.map(withCameraMoves);
  const L = shotLengths(shots);
  const entries: EdlEntry[] = [];
  const moments: ContactMoment[] = [];
  let extraSec = 0;
  const cold = opts.coldOpen ? shots.findIndex((s) => s.id === opts.coldOpen!.shotId) : -1;
  if (cold > 0) {
    // the flash: the best 0.5 s of that later shot, at the very start (no fade in)
    const w = shotWindow(shots[cold]!.measure, COLD_OPEN_SEC);
    entries.push({ shotId: shots[cold]!.id, clip: cold, kind: "cold_open", inSec: w.inSec, outSec: w.outSec, cutIn: "hard", reason: `cold open: ${COLD_OPEN_SEC} s flash of ${shots[cold]!.id} before shot 1; ${w.reason}`, score: round(w.score, 3) });
    extraSec += COLD_OPEN_SEC;
  }
  for (const [i, s] of shots.entries()) {
    const speed = s.speed && s.speed !== 1 ? s.speed : undefined;
    const sec = (L.frames[i]! / FILM_FPS) * (speed ?? 1); // source seconds for the on-screen length
    // the next shot picks up this one's action: end this one on its motion peak (cut on action)
    // the next shot picks up this one's action, or this one turns around into a turn reveal: cut on the motion peak
    const anchoredIn = i > 0 && isAnchorLocked(shots[i - 1]!.transitionOut);
    const atEnd = s.transitionOut === "world_swap" && !!shots[i + 1] && !anchoredIn;
    // action motion: an action shot's contact moment (the motion peak near the planned point, else the plan's point);
    // an anchored start / a world-swap end fixes the window, so the contact is only recorded there
    const contact = isActionShot(s) ? findContact(s.measure.motion.slice(1).map((v) => Math.max(CONTACT_MOTION_FLOOR, v)), s.measure.fps, { shotId: s.id, ...(s.contact ? { plan: s.contact } : {}), clipSec: s.measure.ssim.length / s.measure.fps }) : undefined;
    const w = shotWindow(s.measure, sec, { cutOnAction: shots[i + 1]?.continues === true || (s.transitionOut === "turn_reveal" && !!shots[i + 1]), fromStart: anchoredIn, atEnd,
      ...(contact && !anchoredIn && !atEnd ? { contactSec: contact.clipSec, ...(speed ? { speed } : {}) } : {}) });
    const { inSec } = w;
    const outSec = round(inSec + sec, 4); // may run past the clip end: the cut holds its last frame (<= 0.5 s)
    const contactIn = contact && contact.clipSec >= inSec - 1e-6 && contact.clipSec < outSec ? contact : undefined;
    if (contactIn) moments.push(contactIn);
    const into = transitionInto(shots, i);
    // a morph bridge sits between the shots: it starts on this shot's first frame, so the cut into it is hard
    const bridged = i > 0 && isBridged(shots[i - 1]!.transitionOut) && opts.bridges?.has(shots[i - 1]!.id);
    const first = entries.length === 0;
    // a transition film's world_swap without its bridge falls back to the snap flash (WORKFLOWS_PLAN §4c)
    const fallback = i > 0 && !bridged && shots[i - 1]!.transitionOut === "world_swap" && opts.switchFallback === "flash";
    const cutIn: CutIn = first ? "fade_in" : i === 0 ? "hard" : bridged ? "hard" : fallback ? "flash" : into.cut;
    const cutInSec = cutIn === "fade_in" ? FADE_IN_SEC : OVERLAP_CUTS.includes(cutIn) ? L.dissolveFrames[i]! / FILM_FPS : undefined;
    const why = [w.reason, i === L.heroIndex ? "hero shot" : "", cutIn === "dissolve" ? "time passes: dissolve" : cutIn === "whip_pan" ? "whip pan" : cutIn === "object_wipe" ? `object wipe (${shots[i - 1]!.wipe ?? "page"})` : cutIn === "flash" ? (fallback ? "switch fallback: snap flash" : "snap flash") : cutIn === "dip" ? "blink dip" : "",
      s.cutSec !== undefined ? `planned cut ${s.cutSec} s` : "", speed ? `speed x${speed}` : "", s.silence ? "silence beat" : "",
      i > 0 && isBridged(shots[i - 1]!.transitionOut) && !bridged ? `${shots[i - 1]!.transitionOut === "world_swap" ? "world swap" : "morph"} bridge not made (bridges off or failed): ${fallback ? "flash cut" : "hard cut"}` : ""].filter(Boolean).join("; ");
    // Part 8: the editor's camera move (one per shot), timed on the shot's on-screen length
    const post = s.camera?.find(isPostCamera);
    const camera = post ? cameraTiming(post, L.frames[i]! / FILM_FPS, post === "handheld" ? seedOf(s.id) : undefined) : undefined;
    const overlay = opts.overlays?.find((o) => o.shotId === s.id);
    const hit = contact ? `contact ${contact.clipSec.toFixed(2)} s (${contact.source}${contact.source === "flow" ? `, strength ${contact.strength.toFixed(2)}` : ""}${contactIn ? "" : ", outside the window: not recorded"})` : "";
    entries.push({ shotId: s.id, ...(cold > 0 || opts.bridges?.size ? { clip: i } : {}), inSec, outSec, cutIn, ...(cutInSec ? { cutInSec } : {}), reason: [why, post ? `camera: ${post} (editor)` : "", hit].filter(Boolean).join("; "), score: round(w.score, 3),
      ...(speed ? { speed } : {}), ...(s.silence ? { silence: true } : {}), ...(cutIn === "object_wipe" ? { wipe: shots[i - 1]!.wipe ?? "page" } : {}),
      ...(camera ? { camera } : {}), ...(overlay ? { overlay: { text: overlay.text } } : {}), ...(contactIn ? { contactSec: round(contactIn.clipSec, 4) } : {}) });
    const bridge = isBridged(s.transitionOut) && shots[i + 1] ? opts.bridges?.get(s.id) : undefined;
    if (bridge) {
      // a world swap's bridge runs up to 4 s (the world transforms around the still anchor); a morph's up to 2 s
      const max = Math.min(bridgeMaxSec(s.transitionOut as "morph" | "world_swap"), opts.bridgeMaxSec ?? Infinity);
      entries.push({ shotId: `${s.id}>${shots[i + 1]!.id}`, clip: bridge.clip, kind: "bridge", inSec: 0, outSec: round(Math.min(max, bridge.sec), 4), cutIn: "hard", reason: `${s.transitionOut === "world_swap" ? "world swap" : "morph"} bridge ${s.id} -> ${shots[i + 1]!.id} (generated from the last frame to the next first frame)` });
      extraSec += Math.min(max, bridge.sec);
    }
  }
  if (opts.endCard) {
    const sec = opts.endCard.sec ?? 2.5;
    entries.push({ shotId: "end_card", kind: "end_card", inSec: 0, outSec: sec, cutIn: "dissolve", cutInSec: DISSOLVE_SEC, reason: `end card${opts.endCard.text ? `: "${opts.endCard.text}"` : ""} + logo`, ...(opts.endCard.text ? { card: { text: opts.endCard.text } } : { card: {} }) });
    extraSec += sec - DISSOLVE_SEC;
  }
  const edl: Edl = {
    entries,
    fadeOutSec: FADE_OUT_SEC,
    look: { heroShotId: shots[L.heroIndex]!.id, grade: "a7-v2", grain: 0, ...look },
    plannedSec: round(L.plannedSec + extraSec, 4),
    filmSec: L.filmSec,
  };
  if (extraSec) edl.filmSec = entryFrames(edl).total / FILM_FPS;
  const peaks = cameraPeaks(edl, shots);
  if (peaks.length) edl.peaks = peaks;
  if (moments.length) {
    // one hero hit: the plan's; else the contact on the film's hero shot (its sub-bass, its strongest effects)
    const heroId = moments.some((c) => c.hero) ? undefined : shots[L.heroIndex]!.id;
    const contacts = filmContacts(edl, moments.map((c) => (c.shotId === heroId ? { ...c, hero: true } : c)));
    if (contacts.length) edl.contacts = contacts;
  }
  return edl;
}

/**
 * Action motion: each entry's contact (entry.contactSec, source seconds) in film time, with its strength / hit / hero
 * from `info` (by shot id). Also re-times edl.contacts after anything moved the cuts (Part 5 beat snapping): call it
 * with edl.contacts. A contact that no longer lies inside its entry's window is dropped. Pure.
 */
export function filmContacts(edl: Edl, info: readonly Pick<FilmContact, "shotId" | "strength" | "hit" | "hero">[]): FilmContact[] {
  const starts = entryStarts(edl);
  const out: FilmContact[] = [];
  for (const [i, e] of edl.entries.entries()) {
    if (e.kind || e.contactSec === undefined || e.contactSec < e.inSec - 1e-6 || e.contactSec >= e.outSec) continue;
    const c = info.find((x) => x.shotId === e.shotId);
    if (!c) continue;
    out.push({ shotId: e.shotId, filmSec: round(starts[i]! / FILM_FPS + (e.contactSec - e.inSec) / (e.speed ?? 1), 4), strength: round(c.strength, 3), ...(c.hit ? { hit: c.hit } : {}), ...(c.hero ? { hero: true } : {}) });
  }
  return out;
}

/** Film frames of each entry (what the assembly cuts: on screen, after a speed change) and the overlap of each cross-transition. */
export function entryFrames(edl: Edl): { frames: number[]; overlap: number[]; total: number } {
  const frames = edl.entries.map((e) => Math.max(1, Math.round(((e.outSec - e.inSec) / (e.speed ?? 1)) * FILM_FPS)));
  const overlap = edl.entries.map((e) => (OVERLAP_CUTS.includes(e.cutIn) ? Math.round((e.cutInSec ?? OVERLAP_DEFAULT[e.cutIn] ?? DISSOLVE_SEC) * FILM_FPS) : 0));
  return { frames, overlap, total: frames.reduce((a, b) => a + b, 0) - overlap.reduce((a, b) => a + b, 0) };
}

/** Where each entry starts on the film's timeline, in film frames (a cross-transition overlaps the entry before). */
export function entryStarts(edl: Edl): number[] {
  const { frames, overlap } = entryFrames(edl);
  const starts: number[] = [];
  let at = 0;
  for (let i = 0; i < frames.length; i++) { if (i) at += frames[i - 1]! - overlap[i]!; starts.push(at); }
  return starts;
}

/**
 * Part 8 sound sync: the film time of every BIG camera move's peak (the shot's own entry, never a cold-open flash).
 * An editor move peaks where it says (a crash zoom lands, the dolly zoom's middle); a generated big move (FPV, bullet
 * time) at the middle of its shot. Pure.
 */
export function cameraPeaks(edl: Edl, shots: Pick<ShotPlan, "id" | "camera">[]): CameraPeak[] {
  const starts = entryStarts(edl);
  const { frames } = entryFrames(edl);
  const out: CameraPeak[] = [];
  for (const [i, e] of edl.entries.entries()) {
    if (e.kind) continue;
    const big = shots.find((s) => s.id === e.shotId)?.camera?.find((m) => CAMERA_LIBRARY[m].big);
    if (!big) continue;
    const local = e.camera && e.camera.kind === big && e.camera.peakSec !== undefined ? e.camera.peakSec : frames[i]! / FILM_FPS / 2;
    out.push({ shotId: e.shotId, move: big, filmSec: round(starts[i]! / FILM_FPS + local, 4) });
  }
  return out;
}

/** One line per cut, for logs and reports. */
export function formatEdl(edl: Edl): string {
  const lines = edl.entries.map((e, i) =>
    `${i + 1}. ${e.shotId}${e.kind ? ` [${e.kind}]` : ""}  in ${e.inSec.toFixed(3)} s  out ${e.outSec.toFixed(3)} s  (${(e.outSec - e.inSec).toFixed(3)} s${e.speed ? ` at x${e.speed}` : ""})  ${e.cutIn}${e.cutInSec ? ` ${e.cutInSec.toFixed(2)} s` : ""}${e.silence ? "  silence" : ""}  | ${e.reason}`);
  if (edl.peaks?.length) lines.push(`camera peaks: ${edl.peaks.map((p) => `${p.shotId} ${p.move} @ ${p.filmSec.toFixed(2)} s`).join(", ")}`);
  if (edl.contacts?.length) lines.push(`contacts: ${edl.contacts.map((c) => `${c.shotId}${c.hit ? ` ${c.hit}` : ""}${c.hero ? " (hero)" : ""} @ ${c.filmSec.toFixed(2)} s, strength ${c.strength.toFixed(2)}`).join(", ")}`);
  if (edl.grammar) lines.push(`grammar: ${[...(edl.grammar.lengths ?? []).map((l) => `${l.shotId} ${l.cutSec.toFixed(2)} s (${l.why})`), ...(edl.grammar.rolls ?? []).map((r) => `${r.from}|${r.to} ${r.kind} ${r.frames > 0 ? "+" : ""}${r.frames} f`), ...(edl.grammar.payoffHoldSec ? [`payoff hold ${edl.grammar.payoffHoldSec.toFixed(2)} s`] : [])].join(", ")}`);
  lines.push(`fade out ${edl.fadeOutSec.toFixed(2)} s · hero ${edl.look.heroShotId} · grade ${edl.look.grade} · grain ${edl.look.grain}${edl.look.match !== undefined ? ` · match ${edl.look.match}` : ""}${edl.plannedSec !== undefined ? ` · planned ${edl.plannedSec.toFixed(2)} s, film ${(edl.filmSec ?? 0).toFixed(3)} s` : ""}`);
  return lines.join("\n");
}

/**
 * The film frames the cut check (§8) looks at, per cut: the last frame of shot N and the first frame of
 * shot N+1 as cut (for a dissolve: the frames just outside the overlap, never a mixed frame).
 */
export function cutFrameIndices(edl: Edl): { from: string; to: string; last: number; first: number }[] {
  const { frames, overlap } = entryFrames(edl);
  const out: { from: string; to: string; last: number; first: number }[] = [];
  let start = 0; // film frame where shot i starts
  for (let i = 0; i < frames.length - 1; i++) {
    const nextStart = start + frames[i]! - overlap[i + 1]!;
    out.push({ from: edl.entries[i]!.shotId, to: edl.entries[i + 1]!.shotId, last: nextStart - 1, first: nextStart + overlap[i + 1]! });
    start = nextStart;
  }
  return out;
}
