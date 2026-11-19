import type { ProgressEvent } from "./events";

/** Pipeline stages stored per event (SPEC_ADDENDUM_2 §4.1). */
export const PIPELINE_STAGES = [
  "script", "shotlist", "character_sheet", "location_ref", "keyframe", "video_queued", "video_running", "video_done",
  "continuity", "fix", "assembly", "done", "failed", "waiting_quota",
] as const;
export type PipelineStage = (typeof PIPELINE_STAGES)[number];

/** The 7 pills of the public rail, and which stages light each one. */
export const RAIL = [
  { id: "script", label: "Script", stages: ["script"] },
  { id: "shots", label: "Shots", stages: ["shotlist"] },
  { id: "characters", label: "Characters", stages: ["character_sheet", "location_ref"] },
  { id: "keyframes", label: "Keyframes", stages: ["keyframe"] },
  { id: "video", label: "Video", stages: ["video_queued", "video_running", "video_done"] },
  { id: "check", label: "Check", stages: ["continuity", "fix"] },
  { id: "film", label: "Film", stages: ["assembly", "done"] },
] as const;
export const railFor = (stage: string) => RAIL.findIndex((r) => (r.stages as readonly string[]).includes(stage));

/** Map a worker progress event + node type to a pipeline stage. */
export function stageFor(nodeType: string, ev: Pick<ProgressEvent, "status" | "continuity">): PipelineStage {
  if (ev.status === "waiting_quota") return "waiting_quota";
  if (ev.continuity) return "continuity";
  if (ev.status === "failed") return "failed";
  switch (nodeType) {
    case "character_sheet": return "character_sheet";
    case "location_ref": return "location_ref";
    case "shot_keyframe": return "keyframe";
    case "shot_video": return ev.status === "succeeded" ? "video_done" : ev.status === "running" ? "video_running" : "video_queued";
    case "final_film": return ev.status === "succeeded" ? "done" : "assembly";
    default: return "script";
  }
}

/**
 * What the public live view and the in-app drawer receive: no user ids, no
 * internal keys or URLs, no secrets; media only as short-lived presigned URLs.
 */
export interface PublicPipelineEvent {
  ts: string;
  stage: PipelineStage;
  status: string;
  label: string; // e.g. "SH2 keyframe", "Character: Mara"
  message?: string;
  thumbUrl?: string;
  continuity?: { score: "green" | "amber" | "red"; reason: string };
}

export interface LiveStatus {
  mode: "live" | "replay" | "none";
  runId?: string;
  title?: string;
  startedAt?: string;
  recordedAt?: string;
}
