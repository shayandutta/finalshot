import { NEAR_STILL_FLOW_PX, type MotionStats } from "../media/motion";

/** What the near-still rule needs from a shot_video node's params (v2 plans carry the resolved spec; older ones don't). */
export interface MotionPlanParams {
  motion?: string; // "ambient" = living still (ffmpeg), never judged on motion
  cameraMove?: string;
  motionPrompt?: string;
  spec?: { move?: string; action?: string; actionLater?: string };
}

/** Physical motion words: a planned action with one of these should visibly move (sits / waits / gazes do not). */
const MOTION_WORDS = /\b(?:walk|run|turn|rais|lift|lower|open|clos|pour|pick|push|pull|reach|wav|climb|jump|danc|swing|throw|toss|carr|drag|ride|rides|riding|step|stride|spin|nod|shak|stir|wip|rush|fly|flies|flying|fall|drop|swim|paddl|gallop|trot|kneel|stand(?:s)? up|sits? down|lean|hand(?:s|ing)? (?:over|out)|unfold|unroll|light(?:s|ing)? (?:a|the)|strik|blow|flutter|ripple|sway|roll|slid|draw|wrap|tie|ties|tying|knock|hug|embrac|write|writ|brush|sweep|chop|cut|knead|cook|flip)\w*/i;

export interface NearStillResult {
  flowMean: number;
  flowP90: number;
  threshold: number;
  method: MotionStats["method"];
  /** the clip reads near-still (flowMean < threshold) */
  nearStill: boolean;
  /** why the shot was meant to move (camera move / action), empty when it was not */
  planned: string[];
  /** near-still AND planned to move -> fails the clip check (CLIP_RETAKE); near-still otherwise -> only flagged */
  fail: boolean;
  flag: boolean;
  reason?: string;
}

/** Pure: why this shot is meant to move (empty = a still shot is fine). */
export function plannedMotion(p: MotionPlanParams): string[] {
  if (p.motion === "ambient") return [];
  const out: string[] = [];
  const move = p.spec?.move ?? p.cameraMove;
  if (move && move !== "static") out.push(`camera move ${move}`);
  if (p.spec?.actionLater) out.push(`action "${p.spec.actionLater.slice(0, 60)}"`);
  else {
    const action = p.spec?.action ?? p.motionPrompt ?? "";
    const m = MOTION_WORDS.exec(action);
    if (m) out.push(`action "${m[0]}"`);
  }
  return out;
}

/**
 * Pure: the near-still rule (Shayan 2026-11-23). A clip whose mean flow is below NEAR_STILL_FLOW_PX FAILS (one retake
 * under CLIP_RETAKE) when the shot has a camera move or a planned action; otherwise it is only flagged in the job record.
 * An ambient shot (living still) is never judged on motion.
 */
export function nearStillRule(stats: Pick<MotionStats, "flowMean" | "flowP90" | "method">, p: MotionPlanParams, threshold = NEAR_STILL_FLOW_PX): NearStillResult {
  const planned = plannedMotion(p);
  const nearStill = p.motion !== "ambient" && stats.flowMean < threshold;
  const fail = nearStill && planned.length > 0;
  return {
    flowMean: stats.flowMean, flowP90: stats.flowP90, threshold, method: stats.method, nearStill, planned, fail, flag: nearStill && !fail,
    ...(nearStill ? { reason: `clip is near-still (mean flow ${stats.flowMean} < ${threshold} px/frame)${fail ? ` but the shot plans ${planned.join(" and ")}` : ""}` } : {}),
  };
}
