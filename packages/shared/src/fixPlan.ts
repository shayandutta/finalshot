import { z } from "zod";

/** At most this many automatic fix rounds per shot (SPEC §6.4). */
export const MAX_FIX_ROUNDS = 2;

/** What the fix planner LLM returns for one red shot. */
export const FixPlanSchema = z.object({
  newPrompt: z.string().min(10).max(800),
  why: z.string().min(1).max(300),
});
export type FixPlan = z.infer<typeof FixPlanSchema>;

/** One shot in the cost preview. */
export interface FixPreviewShot {
  videoNodeId: string;
  keyframeNodeId: string;
  round: number; // the round this fix would be (1 or 2)
  reason: string; // why the checker flagged it
  oldPrompt: string;
  newPrompt: string;
  why: string;
  credits: number; // keyframe + video
}

export interface FixPreview {
  shots: FixPreviewShot[];
  needsManual: { videoNodeId: string; keyframeNodeId: string; reason: string }[];
  estimatedCredits: number;
}

/** POST /projects/:id/fix-drifted?confirm=true body: the prompts the user approved. */
export const FixConfirmBody = z.object({
  shots: z.array(z.object({ keyframeNodeId: z.string().min(1), newPrompt: z.string().min(10).max(800) })).min(1).max(10),
});
