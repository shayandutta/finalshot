import type { CreateNodeInput, FixPreview, PublicPipelineEvent, RunReport, ShotList, StalePreview } from "@frameloop/shared";
import type { ApiNode, ApiProject, ProjectSummary } from "./types";

export const API_URL = process.env.NEXT_PUBLIC_API_URL!;
export const API_TOKEN = process.env.NEXT_PUBLIC_DEV_API_TOKEN!;

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

/** Turn any API error body into one readable line. */
function errorText(body: any, status: number): string {
  if (body?.issues?.length) return body.issues.map((i: any) => (i.path ? `${i.path}: ${i.message}` : i.message)).join("; ");
  const m = body?.message;
  if (Array.isArray(m)) return m.join("; ");
  if (typeof m === "string") return m;
  if (typeof m?.message === "string") return m.message;
  return `request failed (${status})`;
}

async function request<T>(method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<T> {
  const res = await fetch(`${API_URL}${path}`, {
    method,
    headers: { Authorization: `Bearer ${API_TOKEN}`, ...(body ? { "Content-Type": "application/json" } : {}), ...headers },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new ApiError(errorText(data, res.status), res.status);
  return data as T;
}

const idem = () => ({ "Idempotency-Key": crypto.randomUUID() });

export const api = {
  listProjects: () => request<ProjectSummary[]>("GET", "/projects"),
  createProject: (title: string) => request<ProjectSummary>("POST", "/projects", { title }),
  getProject: (id: string) => request<ApiProject>("GET", `/projects/${id}`),
  addNode: (projectId: string, input: CreateNodeInput) => request<ApiNode>("POST", `/projects/${projectId}/nodes`, input),
  patchNode: (id: string, body: { params?: Record<string, unknown>; seed?: number }) =>
    request<StalePreview & { node: ApiNode }>("PATCH", `/nodes/${id}`, body),
  deleteNode: (id: string) => request<StalePreview>("DELETE", `/nodes/${id}`),
  addEdge: (fromNodeId: string, toNodeId: string) => request<{ edge: { id: string } } & StalePreview>("POST", "/edges", { fromNodeId, toNodeId }),
  deleteEdge: (id: string) => request<StalePreview>("DELETE", `/edges/${id}`),
  generateNode: (id: string) => request<{ jobId: string | null; reused: boolean }>("POST", `/nodes/${id}/generate`, undefined, idem()),
  recheckContinuity: (id: string) => request<{ jobId: string }>("POST", `/nodes/${id}/continuity`, undefined, idem()),
  generateProject: (id: string, scope: "stale" | "all") =>
    request<{ jobIds: string[]; skipped: { nodeId: string; reason: string }[]; estimatedCredits: number }>(
      "POST", `/projects/${id}/regenerate-stale?scope=${scope}`, undefined, idem(),
    ),
  quickstart: (projectId: string, script: string) =>
    request<{ shotList: ShotList; repairs: number }>("POST", `/projects/${projectId}/quickstart`, { script, fictional: true }),
  approveShotList: (projectId: string, shotList: ShotList) =>
    request<{ nodes: number; edges: number }>("POST", `/projects/${projectId}/quickstart/approve`, { shotList }),
  fixPreview: (projectId: string) => request<FixPreview>("POST", `/projects/${projectId}/fix-drifted`),
  fixConfirm: (projectId: string, shots: { keyframeNodeId: string; newPrompt: string }[]) =>
    request<{ jobIds: string[]; estimatedCredits: number }>("POST", `/projects/${projectId}/fix-drifted?confirm=true`, { shots }, idem()),
  report: (projectId: string) => request<RunReport>("GET", `/projects/${projectId}/report`),
  usage: () => request<{ providerMode: string; cloudflare: { neuronsToday: number; neuronBudget: number }; kaggle?: { gpuMinutesThisWeek: number; gpuMinutesBudget: number; runInProgress: boolean } }>("GET", "/usage"),
  pipeline: (projectId: string) => request<{ runId: string | null; events: PublicPipelineEvent[]; stats: null | { elapsedSec: number; retries: number; kaggleMinutes: number; cloudflareImages: number; llmCalls: number; stages: Record<string, { first: string; last: string; count: number }> } }>("GET", `/projects/${projectId}/pipeline`),
  useCurrentModels: (projectId: string) => request<{ switched: number; staleNodeIds: string[]; estimatedCredits: number }>("POST", `/projects/${projectId}/use-current-models`),
  credits: () => request<{ available: number }>("GET", "/credits"),
  eventsUrl: (projectId: string) => `${API_URL}/projects/${projectId}/events?token=${encodeURIComponent(API_TOKEN)}`,
};
