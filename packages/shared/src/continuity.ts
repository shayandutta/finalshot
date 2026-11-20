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
  people: z.number().int().min(0).max(20), // human figures in the busiest frame; every visible copy counts
  samePersonRepeated: z.boolean(), // the same person appears more than once in one frame (copied front/side/back layout)
  identity: score,
  outfit: score,
  setting: score,
  style: score,
  realism: score,
  anatomy: score,
  artifacts: score,
  // keyframes only (ROADMAP R3): how well the frame matches its planned first frame, and indoor/outdoor
  shotMatch: score.optional(),
  interior: z.boolean().optional(),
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
  people: number;
  samePersonRepeated: boolean;
  model?: string; // which model judged (a "-lite" fallback is a weaker judge)
  shotMatch?: number; // keyframes: 0-10 vs the planned first frame
  interior?: boolean; // keyframes: the frame shows an indoor space
}

/**
 * Programmatic keyframe check (no LLM): SSIM of the clip's first / last frame vs its keyframe.
 * Calibrated on FastWan clips (2026-11-20): own keyframe first ~0.986, a wrong keyframe 0.65;
 * last frames 0.31-0.55 for clips that visibly drifted. An i2v clip must START on its keyframe.
 */
export const FIRST_FRAME_MIN = 0.85;
export const LAST_FRAME_DRIFT = 0.4;
export function applyKeyframeCheck(v: ShotVerdict, sim: { first: number; last: number }): ShotVerdict {
  const criteria = { ...v.criteria, firstFrame: Math.round(sim.first * 1000) / 1000, lastFrame: Math.round(sim.last * 1000) / 1000 } as ShotVerdict["criteria"];
  if (sim.first < FIRST_FRAME_MIN) {
    return { ...v, criteria, score: "red", reason: `doesn't start from its keyframe (first-frame match ${sim.first.toFixed(2)}) · ${v.reason}`.slice(0, 200) };
  }
  if (sim.last < LAST_FRAME_DRIFT && v.score === "green") {
    return { ...v, criteria, score: "amber", reason: `drifts from its keyframe (end match ${sim.last.toFixed(2)}) · ${v.reason}`.slice(0, 200) };
  }
  return { ...v, criteria };
}

/** flash-lite (the quota fallback) misses outfit changes: its verdicts are labelled weaker. */
export const isWeakerJudge = (model?: string | null) => !!model && /lite/i.test(model);

/**
 * Keyframe gate (HOTFIX): a keyframe goes to video only if it is a photograph, shows exactly
 * the people planned for the shot (no copies of one person) and the judge does not call it red.
 * Returns the problems; empty = pass.
 */
/** A keyframe below this shot-match score doesn't show the planned shot (R3). */
export const MIN_SHOT_MATCH = 6;

export function keyframeGateProblems(v: ShotVerdict, plannedPeople: number, opts: { photographic?: boolean; interior?: boolean } = {}): string[] {
  const problems: string[] = [];
  if (v.shotMatch !== undefined && v.shotMatch < MIN_SHOT_MATCH) problems.push(`doesn't match the planned shot (${v.shotMatch}/10): ${v.reason}`);
  if (opts.interior !== undefined && v.interior !== undefined && v.interior !== opts.interior) problems.push(opts.interior ? "outdoors, but the place is indoors" : "indoors, but the place is outdoors");
  if ((opts.photographic ?? true) && v.medium !== "photograph") problems.push(`looks like ${v.medium.replace("_", " ")}, not a photograph`);
  if (v.samePersonRepeated) problems.push(`the same person appears ${v.people > 1 ? `${v.people} times` : "more than once"} (copied the reference layout)`);
  else if (v.people !== plannedPeople) problems.push(`${v.people} ${v.people === 1 ? "person" : "people"} in frame, ${plannedPeople} planned`);
  if (v.score === "red" && problems.length === 0) problems.push(v.reason);
  return problems;
}

const LABEL: Record<Criterion, string> = {
  identity: "face", outfit: "outfit", setting: "setting", style: "style", realism: "realism", anatomy: "anatomy", artifacts: "artifacts",
};

/** Turn the judge's reply into green / amber / red. `photographic` = the film's look is photographic (the default). */
export function scoreShot(reply: ContinuityReply, opts: { photographic?: boolean } = {}): ShotVerdict {
  return { ...scoreCriteria(reply, opts), ...(reply.shotMatch !== undefined ? { shotMatch: reply.shotMatch } : {}), ...(reply.interior !== undefined ? { interior: reply.interior } : {}) };
}

function scoreCriteria(reply: ContinuityReply, opts: { photographic?: boolean } = {}): ShotVerdict {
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
    people: reply.people,
    samePersonRepeated: reply.samePersonRepeated,
  };
}
