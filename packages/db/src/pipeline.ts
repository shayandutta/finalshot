import type { PrismaClient, Prisma } from "../generated/client";
import { stageFor, type PipelineStage, type ProgressEvent } from "@frameloop/shared";

export const SHOWCASE_CHANNEL = "frameloop:showcase";

/** Short human label for an event row (no ids, no keys). */
function labelFor(node: { type: string; params: unknown } | null): string {
  if (!node) return "Project";
  const p = node.params as Record<string, unknown>;
  const short = (s: unknown) => String(s ?? "").split(/[.:]/)[0]!.slice(0, 40);
  switch (node.type) {
    case "character_sheet": return `Character · ${short(p.description)}`;
    case "location_ref": return `Location · ${short(p.description)}`;
    case "shot_keyframe": return `Keyframe · ${short(p.action)}`;
    case "shot_video": return `Shot · ${short(p.motionPrompt)}`;
    case "final_film": return "Final film";
    default: return node.type;
  }
}

/**
 * Persist one pipeline event for the project's active run (SPEC_ADDENDUM_2 §4.1).
 * Returns the row (or null when the project has no active run). The caller
 * publishes SHOWCASE_CHANNEL for showcase projects so the public stream updates.
 */
export async function recordPipelineEvent(
  prisma: PrismaClient,
  input: { projectId: string; nodeId?: string; stage?: PipelineStage; status: string; message?: string; continuity?: ProgressEvent["continuity"] },
) {
  const project = await prisma.project.findUnique({ where: { id: input.projectId }, select: { activeRunId: true, showcase: true } });
  if (!project?.activeRunId) return null;
  const node = input.nodeId ? await prisma.node.findUnique({ where: { id: input.nodeId }, select: { type: true, params: true, outputKey: true } }) : null;
  const stage = input.stage ?? stageFor(node?.type ?? "", { status: input.status as ProgressEvent["status"], continuity: input.continuity });
  const payload: Record<string, unknown> = { label: labelFor(node), nodeType: node?.type };
  if (input.message) payload.message = input.message.slice(0, 300);
  if (input.continuity) payload.continuity = input.continuity;
  if (node?.outputKey && input.status === "succeeded") payload.outputKey = node.outputKey; // resolved to a presigned URL on the way out
  const row = await prisma.pipelineEvent.create({
    data: { projectId: input.projectId, runId: project.activeRunId, stage, nodeId: input.nodeId, status: input.status, payload: payload as Prisma.InputJsonValue },
  });
  return { row, showcase: project.showcase };
}
