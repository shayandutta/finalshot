import type { NodeType, StalePreview } from "@frameloop/shared";

export type NodeStatus = "idle" | "stale" | "queued" | "running" | "waiting_quota" | "succeeded" | "failed";

export interface ApiNode {
  id: string;
  projectId: string;
  type: NodeType;
  params: Record<string, unknown>;
  seed: number;
  status: NodeStatus;
  version: number;
  fixRounds: number;
  modelId: string;
  outputKey: string | null;
  outputUrl: string | null;
  /** Part D: shot keyframe approved for Animate (storyboard); shot video in/out of Re-render final */
  approved?: boolean | null;
  /** the plan's shot / place / person id this node was built from */
  planKey?: string | null;
  /** shot video: living-still preview while the real clip renders */
  previewUrl?: string | null;
  createdAt: string;
  continuity?: ContinuityView | null;
  /** status of a queued/running continuity check, if any */
  continuityJob?: "queued" | "running" | "waiting_quota" | null;
}

export interface ContinuityView {
  score: "green" | "amber" | "red";
  reason: string;
  sameFace?: number;
  outfitMatches?: boolean;
  settingConsistent?: boolean;
  frameUrls?: string[];
}

export interface ApiEdge {
  id: string;
  fromNodeId: string;
  toNodeId: string;
}

export interface ApiProject {
  id: string;
  title: string;
  createdAt: string;
  nodes: ApiNode[];
  edges: ApiEdge[];
  stale: StalePreview;
}

export interface ProjectSummary {
  id: string;
  title: string;
  createdAt: string;
  summary?: { shots: number; checked: number; drifted: number; generating: boolean; posterUrl: string | null };
}
