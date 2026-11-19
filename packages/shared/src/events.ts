import { z } from "zod";

/**
 * Realtime progress event (SPEC §5.8). Workers publish these on Redis
 * pub/sub; the API streams them to the browser over SSE (Milestone 4).
 */
export const ProgressEventSchema = z.object({
  projectId: z.string(),
  nodeId: z.string(),
  jobId: z.string().optional(),
  status: z.enum(["idle", "stale", "queued", "running", "waiting_quota", "succeeded", "failed"]),
  progress: z.number().min(0).max(1).optional(),
  message: z.string().optional(),
  continuity: z
    .object({ score: z.enum(["green", "amber", "red"]), reason: z.string() })
    .optional(),
});
export type ProgressEvent = z.infer<typeof ProgressEventSchema>;

export const projectChannel = (projectId: string) => `frameloop:project:${projectId}`;

/** Queue names (SPEC §5.7). The outbox row's `queue` column holds one of these. */
export const QUEUES = { generation: "generation", continuity: "continuity", assembly: "assembly", media: "media" } as const;
export type QueueName = (typeof QUEUES)[keyof typeof QUEUES];
