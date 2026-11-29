import { z } from "zod";
import { NodeTypeSchema } from "./nodeTypes";

/** HTTP request bodies, shared by the API (validation) and the web app (typing). */

export const CreateProjectBody = z.object({ title: z.string().min(1).max(200) });

export const CreateNodeBody = z.object({
  type: NodeTypeSchema,
  params: z.record(z.string(), z.unknown()),
  seed: z.number().int().nonnegative().optional(),
});

// Partial params are merged into the existing ones, then re-validated per type.
export const PatchNodeBody = z
  .object({
    params: z.record(z.string(), z.unknown()).optional(),
    seed: z.number().int().nonnegative().optional(),
  })
  .refine((b) => b.params !== undefined || b.seed !== undefined, "send params and/or seed");

export const CreateEdgeBody = z.object({
  fromNodeId: z.string().min(1),
  toNodeId: z.string().min(1),
});

export type CreateNodeInput = z.infer<typeof CreateNodeBody>;
/** PATCH /nodes/:id/approval: true/false = user choice; null = back to the verdict default (green/amber on, red off). */
export const ApprovalBody = z.object({ approved: z.boolean().nullable() });

/** GET /projects/:id/cost-preview: estimated $ for each action button, plus spend so far. */
export interface CostPreview {
  spentUsd: number; // this film: succeeded actual + in-flight estimates
  filmBudgetUsd: number;
  todayUsd: number;
  dailyLimitUsd: number;
  generateUsd: number; // idle + stale + failed nodes at their current models
  staleUsd: number;
  fixUsd: number; // red shots: keyframe + video
  rerenderFinalUsd: number; // approved shots at the final tier
  approvedShots: number;
  /** "Animate approved shots": the clips (and film) it starts; null = no keyframe approved yet. */
  animate: ActionPrice | null;
  /** "Remake": every shot video again with new seeds, then the film; null = no shot videos. */
  remake: ActionPrice | null;
  /** "Regenerate?" on a failed item: everything not up to date (idle/stale/failed) + clips chained to a new take. */
  regenerate: ActionPrice;
  /** While it is made: spend so far and a rough ETA. */
  progress: GenerationProgress;
}

/** One button's price, from a rolled-back dry run of the button's own job-creating path. */
export interface ActionPrice {
  usd: number;
  jobs: number;
  /** real video clips among them (living stills excluded) */
  videos: number;
}

export interface GenerationProgress {
  /** succeeded jobs, at their recorded cost (or estimate when the provider reported none) */
  spentDoneUsd: number;
  /** queued / running / waiting jobs, at their estimate */
  inFlightUsd: number;
  clips: { done: number; total: number };
  frames: { done: number; total: number };
  /** minutes left, only from our own past runs; null = no data (show the stage and the count instead) */
  etaMinutes: number | null;
}

export type PatchNodeInput = z.infer<typeof PatchNodeBody>;
export type CreateEdgeInput = z.infer<typeof CreateEdgeBody>;

/** What PATCH /nodes/:id and POST /edges return alongside the change. */
export interface StalePreview {
  newlyStale: string[];
  staleNodeIds: string[];
  estimatedCredits: number;
}
