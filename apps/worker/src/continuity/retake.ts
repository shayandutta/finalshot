import type { ContinuityScore } from "@frameloop/shared";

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
}

export interface RetakeResult<T> {
  kept: T;
  keptTake: 1 | 2;
  retook: boolean;
  /** the second take failed too: the better of the two is kept, flagged */
  flagged: boolean;
  checks: (TakeCheck | null)[];
}

const RANK: Record<ContinuityScore, number> = { green: 0, amber: 1, red: 2 };
/** The better of two failed takes: fewer hard problems, then the better score, then fewer soft ones; a tie keeps the first. */
export function betterTake(a: TakeCheck, b: TakeCheck): 1 | 2 {
  const key = (c: TakeCheck) => [c.hard, RANK[c.score], c.soft];
  const ka = key(a), kb = key(b);
  for (let i = 0; i < ka.length; i++) if (ka[i] !== kb[i]) return ka[i]! <= kb[i]! ? 1 : 2;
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
