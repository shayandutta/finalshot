import { z } from "zod";

/**
 * Continuity judge v2 (QUICKSTART_MASTERPLAN §0 D6, §5.7, §5.10 item 8).
 * The vision model sees the character reference(s), the location reference and
 * FOUR frames of the shot (0%, 33%, 66%, 100%) in ONE call, and returns one
 * strict verdict for the whole shot: the medium it sees, plus 0-10 scores per
 * criterion. A judge that passes bad shots is worse than no judge, so:
 *   green  only if EVERY criterion >= 7
 *   red    if ANY criterion <= 4, or (photographic look) the medium is not a photograph,
 *          or the frames switch medium/style mid-shot
 *   amber  otherwise
 */
export const MEDIUMS = ["photograph", "3d_render", "anime", "cartoon", "illustration", "painting"] as const;
export type Medium = (typeof MEDIUMS)[number];

export const CRITERIA = ["identity", "outfit", "setting", "style", "realism", "anatomy", "artifacts"] as const;
export type Criterion = (typeof CRITERIA)[number];
export type Criteria = Record<Criterion, number>;

const score = z.number().min(0).max(10);
export const ContinuityReplySchema = z.object({
  medium: z.enum(MEDIUMS),
  mediumConsistent: z.boolean(), // false if any frame is drawn in a different medium/style than the others
  identity: score,
  outfit: score,
  setting: score,
  style: score,
  realism: score,
  anatomy: score,
  artifacts: score,
  reason: z.string().min(1).max(200),
});
export type ContinuityReply = z.infer<typeof ContinuityReplySchema>;

export const MAX_REASON_WORDS = 15;
export const GREEN_MIN = 7;
export const RED_MAX = 4;

/** Extra rule for the repair loop: the reason must be short (<= 15 words). */
export function checkContinuityReply(reply: ContinuityReply): string[] {
  const words = reply.reason.trim().split(/\s+/).length;
  return words > MAX_REASON_WORDS ? [`reason has ${words} words; use at most ${MAX_REASON_WORDS}`] : [];
}

export type ContinuityScore = "green" | "amber" | "red";

export interface ShotVerdict {
  score: ContinuityScore;
  sameFace: number; // = identity (kept for the badge and older views)
  outfitMatches: boolean; // outfit >= 7
  settingConsistent: boolean; // setting >= 7
  reason: string;
  medium: Medium;
  criteria: Criteria;
}

const LABEL: Record<Criterion, string> = {
  identity: "face", outfit: "outfit", setting: "setting", style: "style", realism: "realism", anatomy: "anatomy", artifacts: "artifacts",
};

/** Turn the judge's reply into green / amber / red. `photographic` = the film's look is photographic (the default). */
export function scoreShot(reply: ContinuityReply, opts: { photographic?: boolean } = {}): ShotVerdict {
  const photographic = opts.photographic ?? true;
  const criteria = Object.fromEntries(CRITERIA.map((c) => [c, reply[c]])) as Criteria;
  if (!reply.mediumConsistent) criteria.style = Math.min(criteria.style, RED_MAX); // a face drawn in another style mid-film
  const worst = [...CRITERIA].sort((a, b) => criteria[a] - criteria[b])[0]!;
  const min = criteria[worst];

  let score: ContinuityScore;
  let reason = reply.reason;
  if (photographic && reply.medium !== "photograph") {
    score = "red";
    reason = `looks like ${reply.medium.replace("_", " ")}, not a photograph · ${reply.reason}`;
  } else if (min <= RED_MAX) {
    score = "red";
    reason = `${LABEL[worst]} ${min}/10 · ${reply.reason}`;
  } else if (min >= GREEN_MIN) {
    score = "green";
  } else {
    score = "amber";
    reason = `${LABEL[worst]} ${min}/10 · ${reply.reason}`;
  }
  return {
    score,
    sameFace: criteria.identity,
    outfitMatches: criteria.outfit >= GREEN_MIN,
    settingConsistent: criteria.setting >= GREEN_MIN,
    reason: reason.slice(0, 200),
    medium: reply.medium,
    criteria,
  };
}
