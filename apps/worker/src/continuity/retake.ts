import type { ContinuityScore, VideoFault } from "@frameloop/shared";
import { MOTION_SCORE_TIE } from "./motionJudge";

/** One take's clip check, as the retake rule needs it. null = the judge could not answer (quota, outage). */
export interface TakeCheck {
  failed: boolean;
  score: ContinuityScore;
  hard: number; // hard clip problems (bodies over time) + 1 when red for another reason
  soft: number;
  reason: string;
  judgedBy: string;
  /** mean flow (px/frame at 320 px) and the near-still outcome, kept in the job record's clipTakes */
  flowMean?: number;
  nearStill?: "fail" | "flag";
  /** B4: the five things best-of-2 compares (true = fine): motion, artifacts, identity, start state, action match */
  axes?: TakeAxes;
  /** item 1 (ACTION_MOTION_PLAN): the motion judge's summary; score breaks best-of ties (a dynamic take beats a floaty one) */
  motion?: TakeMotion;
  /** gap #6: the "did the hit land" verdict (contact shots only); missed / passes_through is already one of `soft` */
  contact?: { landed: boolean; problem?: string; reason: string };
  /** VIDEO_JUDGE=1: the native-video judge's timestamped faults (PROMPT_RETAKE feeds them to the prompt rewriter) */
  faults?: VideoFault[];
}
export interface TakeMotion { score: number; energy: number; slowMo: boolean; camera: string; cameraFits: boolean | null; contactStrength?: number }
export type TakeAxes = Record<"motion" | "artifacts" | "identity" | "startState" | "action", boolean>;
const axesFailed = (c: TakeCheck) => (c.axes ? Object.values(c.axes).filter((ok) => !ok).length : 0);

export interface RetakeResult<T> {
  kept: T;
  keptTake: 1 | 2;
  retook: boolean;
  /** the second take failed too: the better of the two is kept, flagged */
  flagged: boolean;
  checks: (TakeCheck | null)[];
}

const RANK: Record<ContinuityScore, number> = { green: 0, amber: 1, red: 2 };
/**
 * The better of two takes: fewer hard problems, then the better score, then fewer failed axes (motion, artifacts,
 * identity, start state, action: B4), then fewer soft ones, then (item 1) the motion judge: a take that is not slow-mo,
 * then the higher motion score (closer than MOTION_SCORE_TIE = a tie); a tie keeps the first. A take without a motion
 * reading never loses on motion alone.
 */
export function betterTake(a: TakeCheck, b: TakeCheck): 1 | 2 {
  const key = (c: TakeCheck) => [c.hard, RANK[c.score], axesFailed(c), c.soft];
  const ka = key(a), kb = key(b);
  for (let i = 0; i < ka.length; i++) if (ka[i] !== kb[i]) return ka[i]! <= kb[i]! ? 1 : 2;
  if (a.motion && b.motion) {
    if (a.motion.slowMo !== b.motion.slowMo) return a.motion.slowMo ? 2 : 1;
    if (Math.abs(a.motion.score - b.motion.score) >= MOTION_SCORE_TIE) return a.motion.score > b.motion.score ? 1 : 2;
  }
  return 1;
}

/**
 * CLIP_RETAKE (agreed rule, STATUS §8): a clip that fails its check is made again ONCE; a second failure keeps the
 * better take, flagged. Never a third take. A take the judge could not check (quota, outage) is not a failure:
 * an unchecked first take is kept as it is (the continuity job judges it later), an unchecked retake is kept.
 * `retake` is the caller's own generation path (same adapter, same spend accounting); this only decides.
 */
export async function retakeOnce<T>(first: T, check: (take: T, n: 1 | 2) => Promise<TakeCheck | null>, retake: (why: TakeCheck) => Promise<T>): Promise<RetakeResult<T>> {
  const c1 = await check(first, 1);
  if (!c1 || !c1.failed) return { kept: first, keptTake: 1, retook: false, flagged: false, checks: [c1] };
  const second = await retake(c1);
  const c2 = await check(second, 2);
  if (!c2 || !c2.failed) return { kept: second, keptTake: 2, retook: true, flagged: false, checks: [c1, c2] };
  const pick = betterTake(c1, c2);
  return { kept: pick === 1 ? first : second, keptTake: pick, retook: true, flagged: true, checks: [c1, c2] };
}

export interface BestOfResult<T> extends RetakeResult<T> {
  /** the take not kept (stays selectable in Retake clip's side-by-side); undefined when the second take was not made */
  other?: T;
  otherTake?: 1 | 2;
}

/**
 * B4 best-of-2 (BEST_OF=2, hero + big-move shots): a second take is ALWAYS made (another seed, same route), both are
 * checked, the better one is kept (betterTake). Never a third take. A take the judge could not check is not compared:
 * the checked one is kept unless it failed; neither checked -> the first. A second take the provider could not make
 * (`second` returns the first) keeps the first. `flagged` = both takes failed their check.
 */
export async function bestOfTwo<T>(first: T, check: (take: T, n: 1 | 2) => Promise<TakeCheck | null>, second: () => Promise<T>): Promise<BestOfResult<T>> {
  const c1 = await check(first, 1);
  const t2 = await second();
  if (t2 === first) return { kept: first, keptTake: 1, retook: false, flagged: !!c1?.failed, checks: [c1] };
  const c2 = await check(t2, 2);
  let pick: 1 | 2;
  if (c1 && c2) pick = betterTake(c1, c2);
  else if (c1) pick = c1.failed ? 2 : 1;
  else if (c2) pick = c2.failed ? 1 : 2;
  else pick = 1;
  return { kept: pick === 1 ? first : t2, keptTake: pick, retook: true, flagged: !!c1?.failed && !!c2?.failed, checks: [c1, c2], other: pick === 1 ? t2 : first, otherTake: pick === 1 ? 2 : 1 };
}
