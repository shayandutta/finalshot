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
export type PatchNodeInput = z.infer<typeof PatchNodeBody>;
export type CreateEdgeInput = z.infer<typeof CreateEdgeBody>;

/** What PATCH /nodes/:id and POST /edges return alongside the change. */
export interface StalePreview {
  newlyStale: string[];
  staleNodeIds: string[];
  estimatedCredits: number;
}
