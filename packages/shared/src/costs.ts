import type { NodeType } from "./nodeTypes";

/**
 * Credit cost table used for previews and holds. Provider adapters use the same
 * numbers (Milestone 3), so a preview and the real hold always agree.
 * Video is priced per second.
 */
export const CREDIT_COSTS = {
  character_sheet: 10,
  location_ref: 5,
  shot_keyframe: 5,
  shot_video_per_sec: 4,
  final_film: 1,
} as const;

export function estimateCredits(type: NodeType, params: Record<string, unknown>): number {
  switch (type) {
    case "shot_video": {
      const sec = typeof params.durationSec === "number" ? params.durationSec : 5;
      return CREDIT_COSTS.shot_video_per_sec * sec;
    }
    default:
      return CREDIT_COSTS[type];
  }
}
