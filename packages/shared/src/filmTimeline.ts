import type { ShotList } from "./shotList";
import { bridgeMaxSec, isAnchorLocked, isBridged } from "./shotSpec";
import { TRANSITION_BRIDGE_MAX_SEC } from "./transitionFilm";

/**
 * Leftovers L2 (gap #19): where each shot sits on the FILM's timeline as the editor cuts it (apps/worker/src/assembly/
 * edl.ts buildEdl), before any clip exists: the planned lengths plus the editor's structure. The voice track is laid
 * from film 0, so what is heard under a shot is this start (+ the voice offset), not the plain sum of the planned
 * lengths (shotSpans), which ignores:
 *  - the cold open: a COLD_OPEN_SEC flash of a later shot before shot 1 (only when that shot is not the first);
 *  - bridges: after a morph / world swap with a next shot, when bridges are made (renderRouteFor(...).bridges), the
 *    bridge clip on screen for min(bridgeMaxSec(kind), TRANSITION_BRIDGE_MAX_SEC on a transition film); a bridged cut is
 *    hard (no overlap);
 *  - cross-transitions: a dissolve (time passes), a whip pan (the transition, or a whip-pan camera move with no other
 *    transition out) or an object wipe overlap the next shot by DISSOLVE / WHIP / WIPE seconds (whole film frames);
 *  - the hero (the first payoff beat's shot, else the last shot) takes back what the planned overlaps take, so the film
 *    keeps its planned total (shotLengths; as there, an overlap a bridge replaces is still counted).
 * Assumption: every clip is long enough for its planned length (clip lengths are unknown at plan time). The worker's
 * test (assembly/filmTimeline.test.ts) checks these starts against buildEdl's entryStarts. Pure.
 */
export const TIMELINE_FPS = 24;
export const TIMELINE_COLD_OPEN_SEC = 0.5;
export const TIMELINE_OVERLAP_SEC = { dissolve: 0.5, whip_pan: 0.3, object_wipe: 0.5 } as const;

type TimelinePlan = Pick<ShotList, "shots"> & Partial<Pick<ShotList, "coldOpen" | "style" | "beats">>;
export interface TimelineOptions {
  /** bridges are made (renderRouteFor(plan, env).bridges); off = a bridged transition cuts without a bridge */
  bridges?: boolean;
}
export interface TimelineSpan { id: string; startSec: number; endSec: number }

const F = (sec: number) => Math.round(sec * TIMELINE_FPS);

/** The transition out of a shot as the editor sees it ("cut" = none; a whip-pan camera move = a whip pan). */
function transitionOutOf(s: TimelinePlan["shots"][number]): string | undefined {
  const t = s.spec?.transitionOut;
  if (t && t !== "cut") return t;
  return [s.spec?.move, s.spec?.move2].includes("whip_pan" as never) ? "whip_pan" : undefined;
}

/** The overlap (film frames) of the cut into shot i (transitionInto in edl.ts). */
function overlapInto(shots: TimelinePlan["shots"], i: number, bridged: boolean): number {
  if (i === 0 || bridged) return 0;
  const out = transitionOutOf(shots[i - 1]!);
  if (out === "whip_pan") return F(TIMELINE_OVERLAP_SEC.whip_pan);
  if (out === "object_wipe") return F(TIMELINE_OVERLAP_SEC.object_wipe);
  if (out === "snap_flash" || out === "blink" || isAnchorLocked(out)) return 0;
  return shots[i]!.timePasses ? F(TIMELINE_OVERLAP_SEC.dissolve) : 0;
}

/** Each shot's span on the film timeline as the editor cuts it, in film order. Pure. */
export function filmTimeline(list: TimelinePlan, opts: TimelineOptions = {}): TimelineSpan[] {
  const shots = [...list.shots].sort((a, b) => a.order - b.order);
  if (!shots.length) return [];
  const planned = shots.map((s) => F(s.spec?.cutSec ?? s.durationSec));
  const bridgedAfter = shots.map((s, i) => opts.bridges === true && isBridged(transitionOutOf(s)) && !!shots[i + 1]);
  const overlap = shots.map((_, i) => overlapInto(shots, i, i > 0 && bridgedAfter[i - 1]!));
  const payoffBeat = (list.beats ?? []).find((b) => b.kind === "payoff" || b.importance === 3)?.id;
  const heroAt = payoffBeat ? shots.findIndex((s) => s.beatId === payoffBeat) : -1;
  const hero = heroAt >= 0 ? heroAt : shots.length - 1;
  // shotLengths gives the hero every cross-transition's frames as planned, even one a bridge then replaces by a hard cut
  const makeUp = shots.reduce((t, _, i) => t + overlapInto(shots, i, false), 0);
  const frames = planned.map((f, i) => (i === hero ? f + makeUp : f));
  const cold = list.coldOpen ? shots.findIndex((s) => s.id === list.coldOpen!.shotId) > 0 : false;
  const bridgeMax = list.style === "transition" ? TRANSITION_BRIDGE_MAX_SEC : Infinity;
  let at = cold ? F(TIMELINE_COLD_OPEN_SEC) : 0;
  const out: TimelineSpan[] = [];
  for (const [i, s] of shots.entries()) {
    at -= overlap[i]!;
    out.push({ id: s.id, startSec: at / TIMELINE_FPS, endSec: (at + frames[i]!) / TIMELINE_FPS });
    at += frames[i]!;
    if (bridgedAfter[i]) at += F(Math.min(bridgeMaxSec(transitionOutOf(s) as "morph" | "world_swap"), bridgeMax));
  }
  return out;
}
