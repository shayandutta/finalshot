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
  outputKey: string | null;
  outputUrl: string | null;
  createdAt: string;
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
}
